import { randomUUID } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  createReadStream,
} from 'fs';
import { join } from 'path';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { AcessoEncomendaService } from '../common/tenant/acesso-encomenda.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import type { CoordenadasImagemDto } from './dto/coordenadas-imagem.dto';
import type { ImagemMetadadosDto } from './dto/imagem-metadados.dto';
import type { TipoImagemEncomenda } from './imagens.constants';
import type { Imagem } from './interfaces/imagem.interface';
import { processarImagem } from './processamento-imagem.util';

const TABLE = 'imagens';
const TIPOS_PERMITIDOS = ['jpeg', 'jpg', 'png', 'webp'];
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

/** Única `tabela_referencia` com condomínio (o da encomenda). */
const TABELA_ENCOMENDAS = 'encomendas';

const MENSAGEM_LEITURA_IMAGEM =
  'Seu perfil não possui permissão para acessar esta imagem.';
const MENSAGEM_ALTERACAO_IMAGEM =
  'Seu perfil não possui permissão para alterar esta imagem.';
const MENSAGEM_ANEXO_IMAGEM =
  'Seu perfil não possui permissão para anexar imagem a esta encomenda.';

export interface SalvarImagemBase64Params {
  imagemBase64: string;
  metadados: ImagemMetadadosDto;
  uuidReferencia: string;
  tabelaReferencia: string;
  statusMomentoCaptura?: string | null;
  actorEmail: string;
  /**
   * Tipo da imagem, derivado do campo do DTO que a transportou
   * (`imagem_dano_base64` -> 'dano'). Nunca inferido de `nome_original`:
   * o prefixo `dano_` é convenção de apresentação do app legado.
   */
  tipoImagem?: TipoImagemEncomenda;
}

export interface SalvarImagemArquivoParams {
  arquivo: Express.Multer.File;
  uuidReferencia: string;
  tabelaReferencia: string;
  /** Quem envia: precisa poder alterar a encomenda referenciada. */
  autor: JwtPayload;
}

interface PersistirParams {
  nomeArquivo: string;
  nomeOriginal: string;
  tipo: string;
  /** Medidos do arquivo efetivamente gravado, nunca copiados do DTO. */
  tamanho: number;
  altura: number | null;
  largura: number | null;
  comprimida: boolean;
  coordenadas: CoordenadasImagemDto | undefined;
  caminho: string;
  uuidReferencia: string;
  tabelaReferencia: string;
  statusMomentoCaptura: string | null;
  actorEmail: string;
}

/**
 * Fotos de encomenda. A foto não tem condomínio próprio: herda o acesso da
 * encomenda a que pertence (spec `isolamento-multitenant-encomendas`, change
 * `isolar-encomendas-e-derivados`, card #122), pela regra única do
 * `AcessoEncomendaService`.
 */
@Injectable()
export class ImagensService {
  private readonly uploadDir = join(process.cwd(), 'uploads', 'imagens');

  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly acessoEncomenda: AcessoEncomendaService,
    // A foto gravada pelo `super` sai como "plataforma" para quem não é
    // `super` (spec `privacidade-dados-em-respostas`, card #239).
    private readonly privacidade: PrivacidadeRespostaService,
  ) {
    this.ensureUploadDir();
  }

  private ensureUploadDir(): void {
    if (!existsSync(this.uploadDir)) {
      mkdirSync(this.uploadDir, { recursive: true });
    }
  }

  private normalizarTipo(tipo: string): string {
    return tipo.toLowerCase().replace(/^image\//, '');
  }

  private validarTipo(tipo: string): void {
    if (!TIPOS_PERMITIDOS.includes(tipo)) {
      throw new BadRequestException(
        `Tipo de imagem não permitido. Utilize: ${TIPOS_PERMITIDOS.filter((t) => t !== 'jpg').join(', ')}.`,
      );
    }
  }

  private gerarNomeArquivo(tipo: string): string {
    const ext = tipo === 'jpg' ? 'jpeg' : tipo;
    return `${randomUUID()}.${ext}`;
  }

  private obterPartesData(data: Date): {
    ano: string;
    mes: string;
    dia: string;
  } {
    const ano = String(data.getFullYear());
    const mes = String(data.getMonth() + 1).padStart(2, '0');
    const dia = String(data.getDate()).padStart(2, '0');

    return { ano, mes, dia };
  }

  private resolverCaminhosArquivo(
    nomeArquivo: string,
    data: Date,
  ): {
    diretorioAbsoluto: string;
    caminhoAbsoluto: string;
    caminhoRel: string;
  } {
    const { ano, mes, dia } = this.obterPartesData(data);
    const diretorioAbsoluto = join(this.uploadDir, ano, mes, dia);
    const caminhoAbsoluto = join(diretorioAbsoluto, nomeArquivo);
    const caminhoRel = join('uploads', 'imagens', ano, mes, dia, nomeArquivo);

    return {
      diretorioAbsoluto,
      caminhoAbsoluto,
      caminhoRel,
    };
  }

  async salvarDeBase64(
    params: SalvarImagemBase64Params,
    trx?: Knex.Transaction,
  ): Promise<Imagem> {
    const {
      imagemBase64,
      metadados,
      uuidReferencia,
      tabelaReferencia,
      actorEmail,
      statusMomentoCaptura,
      tipoImagem = 'comum',
    } = params;

    const tipoNormalizado = this.normalizarTipo(metadados.tipo);
    this.validarTipo(tipoNormalizado);

    const base64Data = imagemBase64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');

    if (buffer.length === 0) {
      throw new BadRequestException(
        'Conteúdo da imagem está vazio ou inválido.',
      );
    }

    if (buffer.length > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `A imagem excede o tamanho máximo permitido de ${MAX_FILE_SIZE_BYTES / 1024 / 1024}MB.`,
      );
    }

    const tipo = tipoNormalizado === 'jpg' ? 'jpeg' : tipoNormalizado;
    const nomeArquivo = this.gerarNomeArquivo(tipo);
    const { diretorioAbsoluto, caminhoAbsoluto, caminhoRel } =
      this.resolverCaminhosArquivo(nomeArquivo, new Date());

    if (!existsSync(diretorioAbsoluto)) {
      mkdirSync(diretorioAbsoluto, { recursive: true });
    }

    const processada = await processarImagem(buffer, tipoImagem);

    writeFileSync(caminhoAbsoluto, processada.buffer);

    try {
      return await this.persistir(
        {
          nomeArquivo,
          // `nome_original` é gravado sem transformação: o app legado usa o
          // prefixo `dano_` como regra de negócio.
          nomeOriginal: metadados.nome,
          tipo,
          tamanho: statSync(caminhoAbsoluto).size,
          altura: processada.altura,
          largura: processada.largura,
          comprimida: processada.comprimida,
          coordenadas: metadados.coordenadas,
          caminho: caminhoRel,
          uuidReferencia,
          tabelaReferencia,
          statusMomentoCaptura: statusMomentoCaptura ?? null,
          actorEmail,
        },
        trx,
      );
    } catch (error) {
      if (existsSync(caminhoAbsoluto)) {
        unlinkSync(caminhoAbsoluto);
      }
      throw error;
    }
  }

  /**
   * Upload multipart (`POST /imagens`). O `multer` já gravou o arquivo quando
   * isto roda: na recusa, quem descarta o arquivo é o
   * `DescartarUploadRecusadoInterceptor` da rota.
   */
  async salvarDeArquivo(
    params: SalvarImagemArquivoParams,
    trx?: Knex.Transaction,
  ): Promise<Imagem> {
    const { arquivo, uuidReferencia, tabelaReferencia, autor } = params;
    const actorEmail = autor.email;

    await this.assertPodeAnexar(uuidReferencia, tabelaReferencia, autor, trx);

    const partes = arquivo.filename.split('.');
    const ext = partes[partes.length - 1]?.toLowerCase() ?? '';
    const tipo = ext === 'jpg' ? 'jpeg' : ext;
    this.validarTipo(tipo);

    const origemAbsoluta = join(this.uploadDir, arquivo.filename);
    const { diretorioAbsoluto, caminhoAbsoluto, caminhoRel } =
      this.resolverCaminhosArquivo(arquivo.filename, new Date());

    if (!existsSync(diretorioAbsoluto)) {
      mkdirSync(diretorioAbsoluto, { recursive: true });
    }

    // A rota multipart não distingue foto de dano; o limite comum é o default
    // seguro.
    const processada = await processarImagem(
      readFileSync(origemAbsoluta),
      'comum',
    );

    writeFileSync(caminhoAbsoluto, processada.buffer);
    unlinkSync(origemAbsoluta);

    let imagem: Imagem;
    try {
      imagem = await this.persistir(
        {
          nomeArquivo: arquivo.filename,
          nomeOriginal: arquivo.originalname,
          tipo,
          tamanho: statSync(caminhoAbsoluto).size,
          altura: processada.altura,
          largura: processada.largura,
          comprimida: processada.comprimida,
          coordenadas: undefined,
          caminho: caminhoRel,
          uuidReferencia,
          tabelaReferencia,
          statusMomentoCaptura: null,
          actorEmail,
        },
        trx,
      );
    } catch (error) {
      if (existsSync(caminhoAbsoluto)) {
        unlinkSync(caminhoAbsoluto);
      }
      throw error;
    }

    // Fora do `try`: com o registro gravado, o arquivo não pode ser apagado.
    return this.privacidade.mascararAutoriaDe(imagem, autor, trx);
  }

  private async persistir(
    params: PersistirParams,
    trx?: Knex.Transaction,
  ): Promise<Imagem> {
    const qb = trx ?? this.knex;
    const uuid = randomUUID();

    await qb<Imagem>(TABLE).insert({
      uuid,
      uuid_referencia: params.uuidReferencia,
      tabela_referencia: params.tabelaReferencia,
      nome_arquivo: params.nomeArquivo,
      nome_original: params.nomeOriginal,
      tipo: params.tipo,
      tamanho: params.tamanho,
      altura: params.altura,
      largura: params.largura,
      comprimida: params.comprimida,
      latitude: params.coordenadas?.latitude ?? null,
      longitude: params.coordenadas?.longitude ?? null,
      accuracy: params.coordenadas?.accuracy ?? null,
      caminho: params.caminho,
      created_by: params.actorEmail,
      status_momento_captura: params.statusMomentoCaptura,
      updated_by: params.actorEmail,
    });

    return this.findOne(uuid, trx);
  }

  async findOne(uuid: string, trx?: Knex.Transaction): Promise<Imagem> {
    const qb = trx ?? this.knex;
    const imagem = await qb<Imagem>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!imagem) {
      throw new NotFoundException(`Imagem com uuid ${uuid} não encontrada.`);
    }

    return imagem;
  }

  /**
   * Foto para `GET /imagens/:id/arquivo`: 404 se não existir; 403 se o
   * chamador não pode ler a encomenda dela, pela regra de
   * `GET /encomendas/:id`, inclusive quando a encomenda foi excluída.
   */
  async findOneParaLeitura(uuid: string, user: JwtPayload): Promise<Imagem> {
    const imagem = await this.findOne(uuid);
    await this.autorizarPelaEncomenda(imagem, user, 'ler');
    return imagem;
  }

  /**
   * Aplica à foto a regra da encomenda a que ela pertence (inclusive
   * excluída). Foto de outra `tabela_referencia`, ou de encomenda que não
   * existe mais, não tem condomínio: só o `super` passa.
   */
  private async autorizarPelaEncomenda(
    imagem: Pick<Imagem, 'uuid_referencia' | 'tabela_referencia'>,
    user: JwtPayload,
    acao: 'ler' | 'alterar',
    trx?: Knex.Transaction,
  ): Promise<void> {
    const mensagem =
      acao === 'ler' ? MENSAGEM_LEITURA_IMAGEM : MENSAGEM_ALTERACAO_IMAGEM;

    if (imagem.tabela_referencia !== TABELA_ENCOMENDAS) {
      await this.acessoEncomenda.assertPodeLer(null, user, trx, mensagem);
      return;
    }

    await this.acessoEncomenda.autorizarPorUuid(
      imagem.uuid_referencia,
      user,
      { acao, incluirExcluidas: true, mensagem },
      trx,
    );
  }

  /**
   * Upload só para encomenda existente (não excluída) que o autor pode
   * alterar: 400 para outra tabela ou referência inexistente; 403 para
   * encomenda fora do alcance do autor (ex.: de outro condomínio).
   */
  private async assertPodeAnexar(
    uuidReferencia: string,
    tabelaReferencia: string,
    autor: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    if (tabelaReferencia !== TABELA_ENCOMENDAS) {
      throw new BadRequestException(
        `O campo tabela_referencia deve ser ${TABELA_ENCOMENDAS}.`,
      );
    }

    const encomenda = await this.acessoEncomenda.buscarEncomenda(
      uuidReferencia,
      {},
      trx,
    );

    if (!encomenda) {
      throw new BadRequestException(
        'O campo uuid_referencia deve referenciar uma encomenda existente.',
      );
    }

    await this.acessoEncomenda.assertPodeAlterar(
      encomenda,
      autor,
      trx,
      MENSAGEM_ANEXO_IMAGEM,
    );
  }

  /**
   * `GET /imagens`. A rota é só do `super`, para quem o mascaramento da
   * autoria não muda nada; passa pelo helper como as demais saídas (card
   * #239), para não vazar se a rota for aberta a outro perfil.
   */
  async findAll(user: JwtPayload): Promise<Imagem[]> {
    return this.privacidade.mascararAutoria(
      await this.knex<Imagem>(TABLE)
        .whereNull('deleted_at')
        .orderBy('created_at', 'desc')
        .select('*'),
      user,
    );
  }

  /** `GET /imagens/:id`, só do `super` pela rota: ver `findAll`. */
  async findOneParaResposta(uuid: string, user: JwtPayload): Promise<Imagem> {
    return this.privacidade.mascararAutoriaDe(await this.findOne(uuid), user);
  }

  async findByReferencia(
    uuidReferencia: string,
    tabelaReferencia: string,
    trx?: Knex.Transaction,
  ): Promise<Imagem[]> {
    const qb = trx ?? this.knex;
    return qb<Imagem>(TABLE)
      .where({
        uuid_referencia: uuidReferencia,
        tabela_referencia: tabelaReferencia,
      })
      .whereNull('deleted_at')
      .orderBy('created_at', 'asc')
      .select('*');
  }

  serveArquivo(imagem: Imagem): StreamableFile {
    const caminhoAbsoluto = join(process.cwd(), imagem.caminho);

    if (!existsSync(caminhoAbsoluto)) {
      throw new NotFoundException(
        'Arquivo de imagem não encontrado no servidor.',
      );
    }

    return new StreamableFile(createReadStream(caminhoAbsoluto), {
      type: `image/${imagem.tipo}`,
      disposition: 'inline',
      // Lido do disco, e não da coluna `tamanho`: o Content-Length precisa
      // descrever o arquivo realmente servido, sob qualquer circunstância.
      length: statSync(caminhoAbsoluto).size,
    });
  }

  /** Soft delete; 403 se o chamador não pode alterar a encomenda da foto. */
  async excluir(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const imagem = await this.findOne(uuid, trx);
    await this.autorizarPelaEncomenda(imagem, user, 'alterar', trx);
    const qb = trx ?? this.knex;

    await qb<Imagem>(TABLE).where({ uuid }).update({
      deleted_at: this.knex.fn.now(),
      deleted_by: user.email,
      updated_at: this.knex.fn.now(),
      updated_by: user.email,
    });
  }

  /** 403 se o chamador não pode alterar a encomenda da foto. */
  async restaurar(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Imagem> {
    const qb = trx ?? this.knex;

    const imagem = await qb<Imagem>(TABLE)
      .where({ uuid })
      .whereNotNull('deleted_at')
      .first();

    if (!imagem) {
      throw new NotFoundException(
        `Imagem com uuid ${uuid} não encontrada para restauração.`,
      );
    }

    await this.autorizarPelaEncomenda(imagem, user, 'alterar', trx);

    await qb<Imagem>(TABLE).where({ uuid }).update({
      deleted_at: null,
      deleted_by: null,
      updated_at: this.knex.fn.now(),
      updated_by: user.email,
    });

    return this.privacidade.mascararAutoriaDe(
      await this.findOne(uuid, trx),
      user,
      trx,
    );
  }
}
