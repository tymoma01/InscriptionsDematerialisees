import { z } from 'zod';

// Téléphone français : 10 chiffres commençant par 0, espaces tolérés à la saisie
const TELEPHONE_REGEX = /^0[1-9](\s?\d{2}){4}$/;

// Lettres (accents compris), espaces, tirets et apostrophes uniquement — pas de chiffres
const NOM_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ' -]+$/;

// Code postal français : 5 chiffres
const CODE_POSTAL_REGEX = /^\d{5}$/;

export const blocCoordonneesSchema = z.object({
  adresse: z.string().trim().min(1, 'erreur.adresseObligatoire'),
  codePostal: z.string().trim().regex(CODE_POSTAL_REGEX, 'erreur.codePostalFormat'),
  ville: z
    .string()
    .trim()
    .min(1, 'erreur.villeObligatoire')
    .regex(NOM_REGEX, 'erreur.villeFormat'),
  telephone: z
    .string()
    .trim()
    .regex(TELEPHONE_REGEX, 'erreur.telephoneFormat'),
  email: z.string().trim().email('erreur.emailInvalide'),
  contactUrgenceNom: z
    .string()
    .trim()
    .min(1, 'erreur.contactUrgenceNomObligatoire')
    .regex(NOM_REGEX, 'erreur.contactUrgenceNomFormat'),
  contactUrgenceTelephone: z
    .string()
    .trim()
    .regex(TELEPHONE_REGEX, 'erreur.contactUrgenceTelephoneFormat'),
});
