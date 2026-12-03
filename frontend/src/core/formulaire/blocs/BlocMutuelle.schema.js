import { z } from 'zod';

const OUI_NON = ['oui', 'non'];

export const blocMutuelleSchema = z
  .object({
    cas1CmuC: z.enum(OUI_NON, { message: 'erreur.reponseObligatoire' }),
    cas2Ame: z.enum(OUI_NON, { message: 'erreur.reponseObligatoire' }),
    cas3MutuelleIndividuelle: z.enum(OUI_NON, { message: 'erreur.reponseObligatoire' }),
    cas4MutuelleCollective: z.enum(OUI_NON, { message: 'erreur.reponseObligatoire' }),
    certificationAucuneDispense: z.boolean().default(false),
  })
  // La certification est contradictoire dès qu'un des 4 cas de dispense est "Oui" —
  // elle ne peut être cochée que si les 4 cas sont à "Non".
  .refine(
    (valeurs) =>
      !valeurs.certificationAucuneDispense ||
      [valeurs.cas1CmuC, valeurs.cas2Ame, valeurs.cas3MutuelleIndividuelle, valeurs.cas4MutuelleCollective].every(
        (cas) => cas === 'non',
      ),
    {
      message: 'erreur.certificationImpossible',
      path: ['certificationAucuneDispense'],
    },
  );
