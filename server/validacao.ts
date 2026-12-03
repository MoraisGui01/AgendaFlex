import { z } from 'zod';
import { dataValida, horaValida, paraMinutos } from './horarios.ts';

// Esquemas Zod de tudo o que chega pela API

const hora = z.string().refine(horaValida, 'Horário inválido (use HH:MM entre 00:00 e 23:59).');
const data = (mensagem: string) => z.string().refine(dataValida, mensagem);
const status = z.enum(['ativo', 'inativo']);

export const horarioFuncionamentoSchema = z
  .object({
    abertura: hora,
    fechamento: hora,
    intervalo_inicio: hora.optional(),
    intervalo_fim: hora.optional(),
    dias: z.array(z.number().int().min(0).max(6)).min(1, 'Selecione ao menos um dia de funcionamento.'),
  })
  .refine((h) => paraMinutos(h.fechamento) > paraMinutos(h.abertura), {
    message: 'O fechamento deve ser depois da abertura.',
  })
  .refine((h) => !h.intervalo_inicio || !h.intervalo_fim || paraMinutos(h.intervalo_fim) > paraMinutos(h.intervalo_inicio), {
    message: 'O fim do intervalo deve ser depois do início.',
  });

export const localSchema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome do local.'),
  endereco: z.string().trim().min(5, 'Informe o endereço completo.'),
  horario_func: horarioFuncionamentoSchema,
  status: status.default('ativo'),
});

// E-mail opcional: vazio vira null; preenchido é gravado em minúsculas
const emailOpcional = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().toLowerCase().email('E-mail inválido.').nullable(),
);

export const profissionalSchema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome do profissional.'),
  cpf: z.string().trim().refine((v) => v.replace(/\D/g, '').length === 11, 'CPF deve ter 11 dígitos.'),
  registro_conselho: z.string().trim().default(''),
  especialidade: z.string().trim().min(2, 'Informe a especialidade.'),
  /** Mesmo e-mail da conta Google usada na Equipe: liga o profissional ao membro */
  email: emailOpcional.default(null),
  procedimentos_vinculados: z.array(z.string()).default([]),
  status: status.default('ativo'),
});

export const clienteSchema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome do cliente.'),
  whatsapp: z.string().trim().refine((v) => v.replace(/\D/g, '').length >= 10, 'WhatsApp deve ter DDD e número.'),
  nascimento: data('Data de nascimento inválida.'),
  lgpd_consentimento: z.boolean().default(true),
  status: status.default('ativo'),
});

export const procedimentoSchema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome do procedimento.'),
  duracao_min: z.number().int().positive('A duração deve ser maior que zero.'),
  valor: z.number().nonnegative('O valor não pode ser negativo.'),
  orientacoes: z.string().default(''),
  status: status.default('ativo'),
});

export const novoAgendamentoSchema = z.object({
  cliente_id: z.string().min(1, 'Selecione o cliente.'),
  profissional_id: z.string().min(1, 'Selecione o profissional.'),
  local_id: z.string().min(1, 'Selecione o local.'),
  procedimento_id: z.string().min(1, 'Selecione o procedimento.'),
  data_hora_inicio: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'Data e hora em formato inválido.')
    .refine((v) => dataValida(v.slice(0, 10)) && horaValida(v.slice(11, 16)), 'Data ou horário inexistente.'),
  origem: z.enum(['recepcao', 'whatsapp', 'portal', 'lista_espera']).default('recepcao'),
  observacoes: z.string().default(''),
});

// RF04: datas do mês em que o profissional atende em um local
export const disponibilidadeSchema = z
  .object({
    profissional_id: z.string().min(1, 'Selecione o profissional.'),
    local_id: z.string().min(1, 'Selecione o local.'),
    datas: z.array(data('Data inválida (use AAAA-MM-DD).')).min(1, 'Selecione ao menos uma data no calendário.'),
    hora_inicio: hora,
    hora_fim: hora,
    status: status.default('ativo'),
  })
  .refine((d) => paraMinutos(d.hora_fim) > paraMinutos(d.hora_inicio), {
    message: 'O horário final deve ser depois do inicial.',
  });

const dataHora = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'Data e hora em formato inválido.')
  .refine((v) => dataValida(v.slice(0, 10)) && horaValida(v.slice(11, 16)), 'Data ou horário inexistente.')
  .transform((v) => `${v.slice(0, 16)}:00`);

// RF04: período em que o profissional não atende (local vazio = todos os locais)
export const bloqueioSchema = z
  .object({
    profissional_id: z.string().min(1, 'Selecione o profissional.'),
    local_id: z.string().nullish().transform((v) => v || null),
    inicio: dataHora,
    fim: dataHora,
    motivo: z.string().trim().max(200).default(''),
  })
  .refine((b) => b.fim > b.inicio, { message: 'O fim do bloqueio deve ser depois do início.' });

export const statusAgendamentoSchema = z.object({
  status: z.enum(['agendado', 'realizado', 'falta', 'cancelado']),
});

export const extraSchema = z.object({
  procedimento_id: z.string().nullish(),
  nome_procedimento: z.string().trim().min(2, 'Descreva o procedimento extra.'),
  duracao_min: z.number().int().positive('O tempo adicional deve ser maior que zero.'),
  valor: z.number().nonnegative('O valor adicional não pode ser negativo.'),
});

export const listaEsperaSchema = z.object({
  cliente_id: z.string().min(1, 'Selecione o cliente.'),
  profissional_id: z.string().min(1, 'Selecione o profissional.'),
  procedimento_id: z.string().min(1, 'Selecione o procedimento.'),
  local_id: z.string().min(1, 'Selecione o local.'),
  data_desejada: data('Data desejada inválida.'),
  observacoes: z.string().default(''),
});

export const statusListaEsperaSchema = z.object({
  status: z.enum(['aguardando', 'atendido', 'cancelado']),
});

export const estadoWhatsappSchema = z.object({
  agendamento_id: z.string().min(1),
  novo_estado: z.enum(['Aguardando Confirmação', 'Confirmado', 'Cancelado']),
});

export const eventoSessaoSchema = z.object({
  evento: z.enum(['LOGIN_GOOGLE', 'LOGOFF_GOOGLE']),
});

export const periodoSchema = z.object({
  from: data('Data inicial inválida.').default('2000-01-01'),
  to: data('Data final inválida.').default('2099-12-31'),
});

// ---------------------------------------------------------------- Organizações e equipe

const nomeOrganizacao = z
  .string()
  .trim()
  .min(3, 'O nome da organização precisa ter ao menos 3 letras.')
  .max(80, 'O nome da organização pode ter no máximo 80 caracteres.');

/** CNPJ opcional: vazio vira null; preenchido precisa ter 14 dígitos e é gravado com a máscara. */
const cnpj = z
  .string()
  .trim()
  .nullish()
  .transform((v) => v?.replace(/\D/g, '') || null)
  .refine((v) => v === null || v.length === 14, 'CNPJ deve ter 14 dígitos.')
  .transform((v) => (v ? `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12)}` : null));

export const novaOrganizacaoSchema = z.object({
  nome: nomeOrganizacao,
  clinica_nome: z.string().trim().max(120).optional(),
  cnpj,
});

export const atualizarOrganizacaoSchema = z.object({
  nome: nomeOrganizacao.optional(),
  clinica_nome: z.string().trim().min(2, 'Informe o nome da clínica.').max(120).optional(),
  cnpj: cnpj.optional(),
});

export const conviteSchema = z.object({
  email: z.string().trim().toLowerCase().email('Informe um e-mail válido.'),
  papel: z.enum(['membro', 'profissional'], 'Papel inválido.').default('membro'),
});

export const papelSchema = z.object({
  papel: z.enum(['dono', 'membro', 'profissional'], 'Papel inválido.'),
});

/** O profissional edita os próprios dados, menos e-mail (é o acesso dele), status e procedimentos (regras da clínica). */
export const meuPerfilSchema = profissionalSchema
  .pick({ nome: true, cpf: true, registro_conselho: true, especialidade: true })
  .partial();
