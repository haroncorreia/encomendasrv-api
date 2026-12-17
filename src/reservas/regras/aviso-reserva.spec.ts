import { textoDoAviso } from './aviso-reserva';

/**
 * Texto do aviso ao morador (change `reservas-de-espacos`, tarefa 4.3, spec
 * `reservas-de-espacos`, "Aviso ao morador nas decisões do admin"): espaço,
 * data, horário e, quando há, o motivo.
 */
describe('textoDoAviso', () => {
  const BLOCO = {
    data: '2031-03-12',
    hora_inicio: '08:00',
    hora_fim: '09:00',
    motivo: 'Manutenção',
  };

  it('Aviso de cancelamento: título, espaço, data, horário e motivo', () => {
    expect(textoDoAviso('cancelada', BLOCO, 'Quadra de tênis')).toEqual({
      titulo: 'Reserva cancelada',
      mensagem:
        'Sua reserva de Quadra de tênis em 12/03/2031, das 08:00 às 09:00, foi cancelada pela administração. Motivo: Manutenção',
    });
  });

  it('aprovada, sem motivo', () => {
    expect(
      textoDoAviso('aprovada', { ...BLOCO, motivo: null }, 'Churrasqueira'),
    ).toEqual({
      titulo: 'Reserva aprovada',
      mensagem:
        'Sua reserva de Churrasqueira em 12/03/2031, das 08:00 às 09:00, foi aprovada.',
    });
  });

  /**
   * Reserva feita pela administração em nome do morador (change
   * `reserva-pela-administracao`, tarefa 3.2, design D7): sem motivo e sem
   * nome de quem a registrou (o texto não recebe pessoa nenhuma).
   */
  describe('Aviso da reserva feita em seu nome', () => {
    it('com horário: título e mensagem com espaço, data e horário', () => {
      expect(
        textoDoAviso(
          'criada_pela_administracao',
          { ...BLOCO, motivo: null },
          'Quadra de tênis',
        ),
      ).toEqual({
        titulo: 'Reserva feita pela administração',
        mensagem:
          'Sua reserva de Quadra de tênis em 12/03/2031, das 08:00 às 09:00, foi feita pela administração.',
      });
    });

    it('no dia inteiro: "dia inteiro" no lugar do horário', () => {
      expect(
        textoDoAviso(
          'criada_pela_administracao',
          {
            data: '2031-04-05',
            hora_inicio: null,
            hora_fim: null,
            motivo: null,
          },
          'Salão de festas',
        ),
      ).toEqual({
        titulo: 'Reserva feita pela administração',
        mensagem:
          'Sua reserva de Salão de festas em 05/04/2031 (dia inteiro) foi feita pela administração.',
      });
    });
  });

  it('recusada, no dia inteiro', () => {
    expect(
      textoDoAviso(
        'recusada',
        {
          data: '2031-04-05',
          hora_inicio: null,
          hora_fim: null,
          motivo: 'Lotação',
        },
        'Salão de festas',
      ),
    ).toEqual({
      titulo: 'Reserva recusada',
      mensagem:
        'Sua reserva de Salão de festas em 05/04/2031 (dia inteiro) foi recusada. Motivo: Lotação',
    });
  });
});
