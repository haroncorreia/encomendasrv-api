import { Module } from '@nestjs/common';
import { AuditoriaModule } from '../auditoria/auditoria.module';
import { PrivacidadeModule } from '../common/privacidade/privacidade.module';
import { Relogio } from '../common/tempo/relogio';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { NotificacoesModule } from '../notificacoes/notificacoes.module';
import { PushModule } from '../push/push.module';
import { AvisosReservaService } from './avisos-reserva.service';
import { BloqueiosController } from './bloqueios.controller';
import { BloqueiosService } from './bloqueios.service';
import { EspacosController } from './espacos.controller';
import { EspacosService } from './espacos.service';
import { ReservasController } from './reservas.controller';
import { ReservasService } from './reservas.service';
import { TempoCondominioService } from './tempo-condominio.service';

/**
 * Reservas de espaços comuns (change `reservas-de-espacos`, card #271): o
 * módulo opcional `reservas` do catálogo. Todas as rotas têm
 * `@RequerModulo('reservas')`.
 */
@Module({
  imports: [AuditoriaModule, PrivacidadeModule, NotificacoesModule, PushModule],
  controllers: [EspacosController, BloqueiosController, ReservasController],
  providers: [
    EspacosService,
    BloqueiosService,
    ReservasService,
    AvisosReservaService,
    TempoCondominioService,
    EscopoCondominioService,
    Relogio,
  ],
})
export class ReservasModule {}
