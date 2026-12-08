import { DataValida } from './validadores';

/** Query de `GET /reservas/espacos/:id/disponibilidade` (`?data=AAAA-MM-DD`). */
export class DisponibilidadeQueryDto {
  @DataValida('Informe a data (AAAA-MM-DD).')
  data!: string;
}
