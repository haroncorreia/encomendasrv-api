import { Module } from '@nestjs/common';
import { AuditoriaModule } from '../auditoria/auditoria.module';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { TransportadorasModule } from '../transportadoras/transportadoras.module';
import { CondominiosController } from './condominios.controller';
import { CondominiosService } from './condominios.service';

/**
 * Importa o `TransportadorasModule` para a criação de condomínio copiar a
 * lista padrão de transportadoras (card #220). Ele importa só o
 * `AuditoriaModule`: não há ciclo.
 */
@Module({
  imports: [AuditoriaModule, TransportadorasModule],
  controllers: [CondominiosController],
  providers: [CondominiosService, EscopoCondominioService],
  exports: [CondominiosService],
})
export class CondominiosModule {}
