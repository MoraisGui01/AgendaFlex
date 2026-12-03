// Formato dos dados que a API devolve

export type StatusCadastro = 'ativo' | 'inativo';
export type StatusAgendamento = 'agendado' | 'realizado' | 'falta' | 'cancelado';
export type EstadoWhatsapp = 'Aguardando Confirmação' | 'Confirmado' | 'Cancelado';
export type Origem = 'recepcao' | 'whatsapp' | 'portal' | 'lista_espera';

interface Registro {
  id: string;
  status: StatusCadastro;
  created_at: string;
}

export interface HorarioFuncionamento {
  abertura: string;
  fechamento: string;
  intervalo_inicio?: string;
  intervalo_fim?: string;
  dias: number[];
}

export interface Local extends Registro {
  nome: string;
  endereco: string;
  horario_func: HorarioFuncionamento;
}

export interface Profissional extends Registro {
  nome: string;
  cpf: string;
  registro_conselho: string;
  especialidade: string;
  /** Mesmo e-mail da conta Google na Equipe: liga o profissional ao membro */
  email: string | null;
  procedimentos_vinculados: string[];
}

export interface Cliente extends Registro {
  nome: string;
  whatsapp: string;
  nascimento: string;
  lgpd_consentimento: boolean;
  lgpd_consentimento_em: string;
}

export interface Procedimento extends Registro {
  nome: string;
  duracao_min: number;
  valor: number;
  orientacoes: string;
}

export interface Extra {
  id: string;
  procedimento_id: string | null;
  nome_procedimento: string;
  duracao_min: number;
  valor: number;
  adicionado_por: string;
  created_at: string;
}

export interface Agendamento {
  id: string;
  cliente_id: string;
  profissional_id: string;
  local_id: string;
  procedimento_id: string;
  data_hora_inicio: string;
  data_hora_fim: string;
  status: StatusAgendamento;
  whatsapp_status: EstadoWhatsapp;
  origem: Origem;
  valor_total: number;
  duracao_total_min: number;
  observacoes: string;
  cliente_nome: string;
  cliente_whatsapp: string;
  profissional_nome: string;
  profissional_especialidade: string;
  local_nome: string;
  procedimento_nome: string;
  procedimento_valor: number;
  procedimento_duracao_min: number;
  procedimento_orientacoes: string;
  extras: Extra[];
}

export interface HorarioLivre {
  hora_inicio: string;
  hora_fim: string;
  data_hora_inicio: string;
}

export interface PedidoEspera {
  id: string;
  cliente_id: string;
  profissional_id: string;
  procedimento_id: string;
  local_id: string;
  data_desejada: string;
  observacoes: string;
  status: 'aguardando' | 'atendido' | 'cancelado';
  cliente_nome: string;
  cliente_whatsapp: string;
  profissional_nome: string;
  procedimento_nome: string;
  local_nome: string;
}

export interface MensagemWhatsapp {
  id: string;
  agendamento_id: string;
  cliente_nome: string;
  telefone: string;
  estado: EstadoWhatsapp;
  conteudo: string;
  direcao: 'enviada' | 'recebida';
  /** Situação na WhatsApp Cloud API (nulo nas mensagens recebidas). */
  entrega: EntregaWhatsapp | null;
  erro: string | null;
  created_at: string;
}

/** RF04: datas do mês e horário em que o profissional atende num local */
export interface Disponibilidade {
  id: string;
  profissional_id: string;
  profissional_nome: string;
  local_id: string;
  local_nome: string;
  /** AAAA-MM-DD, em ordem */
  datas: string[];
  hora_inicio: string;
  hora_fim: string;
  status: StatusCadastro;
  created_at: string;
}

/** RF04: período em que o profissional não atende (local nulo = todos os locais) */
export interface Bloqueio {
  id: string;
  profissional_id: string;
  profissional_nome: string;
  local_id: string | null;
  local_nome: string | null;
  inicio: string;
  fim: string;
  motivo: string;
  created_at: string;
}

export type EntregaWhatsapp ='simulada' | 'enviada' | 'entregue' | 'lida' | 'falhou';

export interface ResultadoEnvioWhatsapp {
  entrega: EntregaWhatsapp;
  erro?: string;
}

export interface StatusWhatsapp {
  modo: 'real' | 'simulado';
  template: string | null;
  webhook: boolean;
}

export interface LogAuditoria {
  id: string;
  usuario: string;
  acao: string;
  entidade: string;
  entidade_id: string;
  detalhes: string;
  created_at: string;
}

export interface Relatorio {
  resumo: {
    total_agendamentos: number;
    realizados: number;
    faltas: number;
    cancelados: number;
    agendados: number;
    taxa_ocupacao_pct: number;
    receita_realizada: number;
  };
  ocupacao_diaria: Array<{ data: string; label: string; ocupacao_pct: number; atendimentos: number }>;
  procedimentos_mais_realizados: Array<{ nome: string; quantidade: number; receita: number }>;
  faltas_vs_realizados: Array<{ name: string; value: number; color: string }>;
}

// ---------------------------------------------------------------- Organizações (tenant)

/** dono e membro usam o sistema todo; profissional só a própria agenda e o próprio cadastro */
export type PapelOrganizacao = 'dono' | 'membro' | 'profissional';

export const ROTULO_PAPEL: Record<PapelOrganizacao, string> = { dono: 'Dono', membro: 'Membro', profissional: 'Profissional' };

/** Cadastro do próprio profissional (GET /api/meu-perfil) */
export interface PerfilProfissional {
  id: string;
  nome: string;
  cpf: string;
  registro_conselho: string;
  especialidade: string;
  email: string | null;
  status: StatusCadastro;
}

/** Organização a que a conta pertence (de GET /api/auth/me) */
export interface Organizacao {
  id: string;
  nome: string;
  papel: PapelOrganizacao;
}

/** Dados da organização atual e da sua clínica (GET /api/organizacao) */
export interface DadosOrganizacao {
  id: string;
  nome: string;
  papel: PapelOrganizacao;
  clinica_id: string;
  clinica_nome: string;
  cnpj: string | null;
  created_at: string;
}

export interface MembroEquipe {
  id: string;
  email: string;
  papel: PapelOrganizacao;
  convidado_por: string;
  created_at: string;
  /** Profissional da clínica com o mesmo e-mail, se houver */
  profissional_id: string | null;
  profissional_nome: string | null;
}
