import { Module } from '@nestjs/common';
import { AuditoriaModule } from '../auditoria/auditoria.module';
import { PrivacidadeModule } from '../common/privacidade/privacidade.module';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { TransportadorasController } from './transportadoras.controller';
import { TransportadorasService } from './transportadoras.service';

@Module({
  imports: [AuditoriaModule, PrivacidadeModule],
  controllers: [TransportadorasController],
  providers: [TransportadorasService, EscopoCondominioService],
  exports: [TransportadorasService],
})
export class TransportadorasModule {}
