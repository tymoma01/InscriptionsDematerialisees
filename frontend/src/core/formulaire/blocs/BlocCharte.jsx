import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Fragment, useEffect, useRef, useState } from 'react';
import { blocCharteSchema } from './BlocCharte.schema';
import SignatureElectronique from '../SignatureElectronique';
import { useTraduction } from '../../i18n/LangueContext';
import { LANGUE_PAR_DEFAUT } from '../../i18n/langues';
import './BlocCharte.css';

// Marge de tolérance sur la comparaison scrollTop + clientHeight >= scrollHeight : compense
// les arrondis de sous-pixel qui varient selon les navigateurs/zoom, sans quoi le bas exact
// de la charte pourrait ne jamais être détecté comme atteint sur certains appareils.
const TOLERANCE_SCROLL_PX = 4;

// Bloc générique "charte" : même contrat que les autres blocs (valeurs, onChange,
// onValiditeChange) — rendu par BlocRenderer via blocRegistry, aucune connaissance du parcours
// global. La mention recopiée n'est qu'une confirmation de lecture (jamais persistée telle
// quelle) ; la preuve légale repose sur le tracé de signature, stocké côté serveur en lien avec
// la version de charte active (voir dossierService.js).
export default function BlocCharte({ valeurs, onChange, onValiditeChange }) {
  const { t, langue } = useTraduction();
  const {
    register,
    formState: { errors, isValid },
    watch,
    setValue,
  } = useForm({
    mode: 'onChange',
    resolver: zodResolver(blocCharteSchema),
    defaultValues: {
      charteMention: valeurs?.charteMention ?? '',
      charteSignatureImage: valeurs?.charteSignatureImage ?? '',
    },
  });

  const valeursSaisies = watch();

  useEffect(() => {
    onChange(valeursSaisies);
  }, [JSON.stringify(valeursSaisies)]);

  useEffect(() => {
    onValiditeChange(isValid);
  }, [isValid]);

  const [charteLue, setCharteLue] = useState(false);
  const noticeRef = useRef(null);

  const verifierCharteLue = () => {
    const noeud = noticeRef.current;
    if (!noeud || charteLue) return;
    if (noeud.scrollTop + noeud.clientHeight >= noeud.scrollHeight - TOLERANCE_SCROLL_PX) {
      setCharteLue(true);
    }
  };

  // Si la charte tient déjà entièrement dans la hauteur du conteneur (pas de défilement
  // possible), débloque automatiquement dès le montage — sinon le candidat resterait bloqué
  // sans aucun moyen de faire défiler quoi que ce soit.
  useEffect(() => {
    verifierCharteLue();
  }, []);

  return (
    <fieldset className="bloc-formulaire bloc-charte">
      <legend>{t('charte.titre')}</legend>

      {/* La signature est rattachée à la charte française active en base : une traduction n'est
          qu'une aide à la lecture, ce que rappelle l'avertissement. */}
      {langue !== LANGUE_PAR_DEFAUT && (
        <p className="bloc-charte__avertissement-traduction">{t('commun.avertissementTraduction')}</p>
      )}

      <div className="bloc-charte__notice" ref={noticeRef} onScroll={verifierCharteLue}>
        {t('charte.sections').map((section, index) => (
          <Fragment key={index}>
            <p>
              {section.titre && <strong>{section.titre}</strong>} {section.texte}
            </p>
            {section.liste && (
              <ul>
                {section.liste.map((element) => (
                  <li key={element}>{element}</li>
                ))}
              </ul>
            )}
          </Fragment>
        ))}
      </div>

      <div className="bloc-charte__confirmation">
        <p>{t('charte.consigneMention')}</p>

        {!charteLue && (
          <p role="alert" className="bloc-charte__alerte-lecture">
            {t('charte.alerteLecture')}
          </p>
        )}

        <label htmlFor="charteMention">
          {t('charte.mentionRecopiee')}&nbsp;<span className="champ-obligatoire">*</span>
        </label>
        <input id="charteMention" type="text" disabled={!charteLue} {...register('charteMention')} />
        {errors.charteMention && <p role="alert">{t(errors.charteMention.message)}</p>}

        <p className="bloc-charte__label-signature">
          {t('charte.signature')}&nbsp;<span className="champ-obligatoire">*</span>
        </p>
        <SignatureElectronique
          valeur={valeursSaisies.charteSignatureImage}
          onChange={(image) => setValue('charteSignatureImage', image, { shouldValidate: true })}
          disabled={!charteLue}
        />
        {errors.charteSignatureImage && <p role="alert">{t(errors.charteSignatureImage.message)}</p>}
      </div>
    </fieldset>
  );
}
