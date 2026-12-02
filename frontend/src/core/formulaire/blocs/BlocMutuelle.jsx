import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTraduction } from '../../i18n/LangueContext';
import { useEffect } from 'react';
import { blocMutuelleSchema } from './BlocMutuelle.schema';
import { propsRadioAccessible } from '../radioAccessible';
import './BlocMutuelle.css';

// Libellés : clés `mutuelle.<champ>` des traductions (core/i18n).
const CAS_DISPENSE = [
  { champ: 'cas1CmuC' },
  { champ: 'cas2Ame' },
  { champ: 'cas3MutuelleIndividuelle' },
  { champ: 'cas4MutuelleCollective' },
];

// Bloc générique "mutuelle" : même contrat que les autres blocs (valeurs, onChange,
// onValiditeChange) — rendu par BlocRenderer via blocRegistry, aucune connaissance du parcours global.
export default function BlocMutuelle({ valeurs, onChange, onValiditeChange }) {
  const { t } = useTraduction();
  const {
    register,
    formState: { errors, isValid },
    watch,
    setValue,
  } = useForm({
    mode: 'onChange',
    resolver: zodResolver(blocMutuelleSchema),
    defaultValues: {
      cas1CmuC: valeurs?.cas1CmuC,
      cas2Ame: valeurs?.cas2Ame,
      cas3MutuelleIndividuelle: valeurs?.cas3MutuelleIndividuelle,
      cas4MutuelleCollective: valeurs?.cas4MutuelleCollective,
      certificationAucuneDispense: valeurs?.certificationAucuneDispense ?? false,
    },
  });

  const valeursSaisies = watch();

  useEffect(() => {
    onChange(valeursSaisies);
  }, [JSON.stringify(valeursSaisies)]);

  useEffect(() => {
    onValiditeChange(isValid);
  }, [isValid]);

  // La certification n'est cochable que si les 4 cas de dispense sont tous renseignés à "Non"
  const aucuneDispense = CAS_DISPENSE.every((cas) => valeursSaisies[cas.champ] === 'non');

  // Dès qu'un cas redevient "Oui" après coup, on décoche automatiquement la certification :
  // sinon la case resterait cochée et désactivée, donc impossible à décocher soi-même.
  useEffect(() => {
    if (!aucuneDispense && valeursSaisies.certificationAucuneDispense) {
      setValue('certificationAucuneDispense', false, { shouldValidate: true });
    }
  }, [aucuneDispense]);

  return (
    <fieldset className="bloc-formulaire bloc-mutuelle">
      <legend>{t('mutuelle.titre')}</legend>

      {CAS_DISPENSE.map((cas) => (
        <fieldset key={cas.champ}>
          <legend>
            {t(`mutuelle.${cas.champ}`)}&nbsp;<span className="champ-obligatoire">*</span>
          </legend>
          <label htmlFor={`${cas.champ}-oui`}>
            <input
              id={`${cas.champ}-oui`}
              type="radio"
              value="oui"
              {...propsRadioAccessible({
                register,
                setValue,
                champ: cas.champ,
                valeur: 'oui',
                valeurCourante: valeursSaisies[cas.champ],
              })}
            />
            {t('commun.oui')}
          </label>
          <label htmlFor={`${cas.champ}-non`}>
            <input
              id={`${cas.champ}-non`}
              type="radio"
              value="non"
              {...propsRadioAccessible({
                register,
                setValue,
                champ: cas.champ,
                valeur: 'non',
                valeurCourante: valeursSaisies[cas.champ],
              })}
            />
            {t('commun.non')}
          </label>
          {errors[cas.champ] && <p role="alert">{t(errors[cas.champ].message)}</p>}
        </fieldset>
      ))}

      <label htmlFor="certificationAucuneDispense">
        <input
          id="certificationAucuneDispense"
          type="checkbox"
          disabled={!aucuneDispense}
          {...register('certificationAucuneDispense')}
        />
        {t('mutuelle.certification')}
      </label>
      {errors.certificationAucuneDispense && <p role="alert">{t(errors.certificationAucuneDispense.message)}</p>}
    </fieldset>
  );
}
