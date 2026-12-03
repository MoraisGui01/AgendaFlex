import crypto from 'node:crypto';

/**
 * Cliente da WhatsApp Cloud API (Meta).
 * Documentação: https://developers.facebook.com/docs/whatsapp/cloud-api
 *
 * Sem token e Phone Number ID o cliente fica "inativo" e o sistema volta ao modo simulado:
 * as mensagens são só registradas no banco, como antes.
 */

export interface ConfigWhatsapp {
  /** Token de acesso (System User token no Meta Business). */
  token: string;
  /** ID do número de telefone remetente (WhatsApp Manager → API Setup). */
  phoneNumberId: string;
  /** Texto livre escolhido por você e informado também no painel da Meta ao cadastrar o webhook. */
  verifyToken: string;
  /** App Secret do aplicativo Meta: valida a assinatura X-Hub-Signature-256 do webhook. */
  appSecret: string;
  /** Nome do modelo (template) aprovado para o pedido de confirmação. Vazio = envia texto livre. */
  template: string;
  /** Idioma do template, ex.: pt_BR. */
  idioma: string;
  /** Versão da Graph API, ex.: v23.0. */
  versao: string;
}

export interface ResultadoEnvio {
  /** ID da mensagem na Meta (wamid), usado para acompanhar entrega e respostas. */
  id: string;
}

export interface ClienteWhatsapp {
  readonly ativo: boolean;
  readonly config: ConfigWhatsapp;
  enviarTemplate(telefone: string, parametros: string[]): Promise<ResultadoEnvio>;
  enviarTexto(telefone: string, texto: string): Promise<ResultadoEnvio>;
}

export class ErroWhatsapp extends Error {}

/**
 * Converte o telefone cadastrado ("(62) 99812-4471") para o formato da API ("5562998124471").
 * Números com 10 ou 11 dígitos são tratados como brasileiros e recebem o 55.
 */
export function normalizarTelefone(telefone: string): string {
  const digitos = telefone.replace(/\D/g, '');
  if (digitos.length === 10 || digitos.length === 11) return `55${digitos}`;
  return digitos;
}

/**
 * Chave para comparar telefones.
 * A Meta às vezes devolve celulares brasileiros sem o nono dígito (556298124471 em vez de 5562998124471),
 * então no Brasil a comparação usa país + DDD + últimos 8 dígitos.
 */
export function chaveTelefone(telefone: string): string {
  const n = normalizarTelefone(telefone);
  if (n.startsWith('55') && (n.length === 12 || n.length === 13)) {
    return `55${n.slice(2, 4)}${n.slice(-8)}`;
  }
  return n;
}

/** Confere a assinatura HMAC-SHA256 que a Meta envia em todo POST do webhook. */
export function assinaturaValida(corpoBruto: Buffer, cabecalho: string | undefined, appSecret: string): boolean {
  if (!appSecret || !cabecalho?.startsWith('sha256=')) return false;
  const esperado = crypto.createHmac('sha256', appSecret).update(corpoBruto).digest('hex');
  const recebido = cabecalho.slice('sha256='.length);
  if (recebido.length !== esperado.length) return false;
  return crypto.timingSafeEqual(Buffer.from(recebido, 'hex'), Buffer.from(esperado, 'hex'));
}

export function configDoAmbiente(env: NodeJS.ProcessEnv = process.env): ConfigWhatsapp {
  const ler = (nome: string) => env[nome]?.trim() ?? '';
  return {
    token: ler('WHATSAPP_TOKEN'),
    phoneNumberId: ler('WHATSAPP_PHONE_NUMBER_ID'),
    verifyToken: ler('WHATSAPP_VERIFY_TOKEN'),
    appSecret: ler('WHATSAPP_APP_SECRET'),
    template: ler('WHATSAPP_TEMPLATE'),
    idioma: ler('WHATSAPP_TEMPLATE_IDIOMA') || 'pt_BR',
    versao: ler('WHATSAPP_API_VERSAO') || 'v23.0',
  };
}

/**
 * Implementação real da interface ClienteWhatsapp, falando com a Graph API da Meta.
 * Nos testes, qualquer objeto que siga a interface pode substituí-la (polimorfismo).
 */
export class ClienteWhatsappCloud implements ClienteWhatsapp {
  readonly ativo: boolean;

  constructor(readonly config: ConfigWhatsapp) {
    this.ativo = Boolean(config.token && config.phoneNumberId);
  }

  enviarTemplate(telefone: string, parametros: string[]): Promise<ResultadoEnvio> {
    return this.enviar({
      to: normalizarTelefone(telefone),
      type: 'template',
      template: {
        name: this.config.template,
        language: { code: this.config.idioma },
        components: [{ type: 'body', parameters: parametros.map((text) => ({ type: 'text', text })) }],
      },
    });
  }

  enviarTexto(telefone: string, texto: string): Promise<ResultadoEnvio> {
    return this.enviar({ to: normalizarTelefone(telefone), type: 'text', text: { body: texto, preview_url: false } });
  }

  private async enviar(corpo: Record<string, unknown>): Promise<ResultadoEnvio> {
    if (!this.ativo) throw new ErroWhatsapp('WhatsApp Cloud API não configurada.');
    const { versao, phoneNumberId, token } = this.config;

    let resposta: Response;
    try {
      resposta = await fetch(`https://graph.facebook.com/${versao}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...corpo }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (erro: any) {
      throw new ErroWhatsapp(`Falha de conexão com a API do WhatsApp: ${erro?.message ?? erro}`);
    }

    const json: any = await resposta.json().catch(() => ({}));
    if (!resposta.ok) {
      const detalhe = json?.error?.error_data?.details || json?.error?.message || `HTTP ${resposta.status}`;
      throw new ErroWhatsapp(`WhatsApp recusou o envio: ${detalhe}`);
    }
    const id = json?.messages?.[0]?.id;
    if (!id) throw new ErroWhatsapp('Resposta inesperada da API do WhatsApp.');
    return { id };
  }
}

export function criarClienteWhatsapp(config: ConfigWhatsapp = configDoAmbiente()): ClienteWhatsapp {
  return new ClienteWhatsappCloud(config);
}
