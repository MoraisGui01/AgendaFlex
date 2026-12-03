import crypto from 'node:crypto';

/**
 * Base de todas as entidades do domínio: objetos com identidade própria (id),
 * que guardam o próprio estado e as regras que o alteram.
 */
export abstract class Entidade {
  protected constructor(public readonly id: string) {}

  static novoId(): string {
    return crypto.randomUUID();
  }

  static agora(): string {
    return new Date().toISOString();
  }

  /** Duas entidades são a mesma quando têm o mesmo id. */
  igual(outra: Entidade): boolean {
    return outra.constructor === this.constructor && outra.id === this.id;
  }
}
