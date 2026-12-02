import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef } from 'react';
import { useTraduction } from '../../i18n/LangueContext';
import { blocDisponibilitesSchema } from './BlocDisponibilites.schema';
import { propsRadioAccessible } from '../radioAccessible';
import { POSTES_BUREAU, POSTES_HOTEL } from '../../referentiels/postes';
import './BlocDisponibilites.css';

// Libellés des options : clés de traduction (core/i18n) construites à partir de chaque code
// (`poste.<code>`, `creneau.<code>`, `jour.<code>`…). Les plages horaires bureau s'affichent telles quelles.
const OPTIONS_POSTES_BUREAU = POSTES_BUREAU.map((code) => ({ code, cle: `poste.${code}` }));
const OPTIONS_POSTES_HOTEL = POSTES_HOTEL.map((code) => ({ code, cle: `poste.${code}` }));

// Deux sous-blocs "Créneaux souhaités" distincts selon le type de poste (voir
// BlocDisponibilites.schema.js pour le vocabulaire de codes correspondant, CRENEAUX_HOTEL/
// CRENEAUX_BUREAU) — un seul affiché à la fois, jamais les deux ensemble (voir typePosteSelectionne
// plus bas), même patron que Poste recherché (bureau)/(hôtel).
const CRENEAUX_HOTEL = ['matin', 'midi', 'soir'].map((code) => ({ code, cle: `creneau.${code}` }));
const CRENEAUX_BUREAU = ['6h-9h', '9h-18h', '18h-21h'].map((code) => ({ code, cle: code }));

const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map((code) => ({
  code,
  cle: `jour.${code}`,
}));

// Jours dont la présence est obligatoire côté hôtellerie (activité du week-end) — même paire que
// le .refine dédié de BlocDisponibilites.schema.js, dupliqué ici tel quel plutôt que partagé
// (deux codes, pas de quoi justifier un import croisé composant/schéma).
const JOURS_WEEK_END_HOTEL = ['samedi', 'dimanche'];

const LANGUES = ['francais', 'anglais', 'autre'].map((code) => ({ code, cle: `langueParlee.${code}` }));

const COMMENT_CONNU = ['bouche_a_oreille', 'internet', 'cooptation', 'autre'].map((code) => ({
  code,
  cle: `commentConnu.${code}`,
}));

const EXPERIENCE = ['aucune', 'plus_6_mois', 'plus_2_ans', 'plus_5_ans'].map((code) => ({
  code,
  cle: `experience.${code}`,
}));

// Bloc générique "disponibilités" : même contrat que BlocCoordonnees (valeurs, onChange,
// onValiditeChange) — rendu par BlocRenderer via blocRegistry, aucune connaissance du parcours global.
export default function BlocDisponibilites({ valeurs, onChange, onValiditeChange }) {
  const { t } = useTraduction();
  const {
    register,
    formState: { errors, isValid },
    watch,
    setValue,
  } = useForm({
    mode: 'onChange',
    resolver: zodResolver(blocDisponibilitesSchema),
    defaultValues: {
      // Retour sur l'étape : booléen déjà transmis -> 'oui'/'non' ; jamais répondu -> aucun choix.
      reponseEtudiant: valeurs?.estEtudiant === true ? 'oui' : valeurs?.estEtudiant === false ? 'non' : undefined,
      disponibiliteImmediate: valeurs?.disponibiliteImmediate ?? true,
      dateDebut: valeurs?.dateDebut ?? '',
      dateFin: valeurs?.dateFin ?? '',
      creneaux: valeurs?.creneaux ?? [],
      joursDisponibles: valeurs?.joursDisponibles ?? [],
      languesParlees: valeurs?.languesParlees ?? [],
      autreLanguePrecision: valeurs?.autreLanguePrecision ?? '',
      typePoste: valeurs?.typePoste,
      posteBureau: valeurs?.posteBureau ?? [],
      autrePosteBureauPrecision: valeurs?.autrePosteBureauPrecision ?? '',
      posteHotel: valeurs?.posteHotel ?? [],
      experience: valeurs?.experience,
      experienceLieu: valeurs?.experienceLieu ?? '',
      experienceMissions: valeurs?.experienceMissions ?? '',
      commentConnu: valeurs?.commentConnu,
      commentConnuPrecision: valeurs?.commentConnuPrecision ?? '',
    },
  });

  // `reponseEtudiant` n'a pas de champ <input> (pastilles Oui/Non, valeur posée par setValue) :
  // enregistré explicitement pour être validé par le schéma comme les autres champs.
  useEffect(() => {
    register('reponseEtudiant');
  }, [register]);

  const valeursSaisies = watch();

  // `reponseEtudiant` ('oui'/'non', saisie interne) transmis au moteur sous la forme attendue par le
  // serveur : `estEtudiant` booléen (undefined tant que rien n'est choisi).
  useEffect(() => {
    const { reponseEtudiant, ...autresValeurs } = valeursSaisies;
    onChange({ ...autresValeurs, estEtudiant: reponseEtudiant === 'oui' ? true : reponseEtudiant === 'non' ? false : undefined });
  }, [JSON.stringify(valeursSaisies)]);

  useEffect(() => {
    onValiditeChange(isValid);
  }, [isValid]);

  const disponibleImmediatement = valeursSaisies.disponibiliteImmediate;
  const autreLangueCochee = (valeursSaisies.languesParlees ?? []).includes('autre');
  const typePosteSelectionne = valeursSaisies.typePoste;
  // Vide dès que le candidat repasse à "Bureau" (ou n'a encore rien choisi) : purement dérivé de
  // typePosteSelectionne, jamais stocké — aucun jour déjà coché n'est donc jamais décoché par ce
  // changement, seuls cet astérisque et la validation associée (voir schéma) se relâchent.
  const jourWeekEndObligatoire = typePosteSelectionne === 'hotel' ? JOURS_WEEK_END_HOTEL : [];
  // Recalculé en dérivé plutôt que lu depuis errors.joursDisponibles : le .refine() correspondant
  // (BlocDisponibilites.schema.js) bloque déjà correctement isValid/"Suivant" (confirmé), mais
  // react-hook-form + zodResolver ne remonte jamais le message d'un .refine() au niveau objet
  // dans `errors` ici (constaté aussi bien sur ce refine que sur les refines déjà en place avant
  // lui — posteBureau/posteHotel/dateDebut/dateFin... — donc pas une régression propre à ce
  // changement) — même contournement déjà adopté dans ce projet pour un problème de fiabilité
  // react-hook-form/zod équivalent, voir calculerErreurCoherenceNir (BlocInfosPerso.jsx).
  // Neutralisé tant qu'aucun jour n'est encore coché : l'erreur de base (`errors.joursDisponibles`,
  // "Sélectionnez au moins un jour disponible") reste seule affichée dans ce cas (voir le rendu).
  const joursDisponiblesSaisis = valeursSaisies.joursDisponibles ?? [];
  const erreurWeekEndHotel =
    typePosteSelectionne === 'hotel' &&
    joursDisponiblesSaisis.length > 0 &&
    !(joursDisponiblesSaisis.includes('samedi') && joursDisponiblesSaisis.includes('dimanche'))
      ? 'erreur.weekEndHotel'
      : null;
  // Même contournement que erreurWeekEndHotel ci-dessus (le .refine() correspondant,
  // BlocDisponibilites.schema.js, bloque déjà correctement isValid/"Suivant" mais ne remonte pas
  // dans errors.creneaux) — couvre ici aussi bien "rien coché" que "9h-18h seul" (pas de garde
  // sur creneauxSaisis.length, contrairement à erreurWeekEndHotel) : errors.creneaux (base
  // .min(1)) s'est révélé peu fiable pour afficher son propre message dans ce cas précis (constaté
  // en test manuel), ce message-ci reste donc la seule source fiable pour "rien coché" côté bureau.
  const creneauxSaisis = valeursSaisies.creneaux ?? [];
  const erreurCreneauxBureau =
    typePosteSelectionne === 'bureau' &&
    !(creneauxSaisis.includes('6h-9h') || creneauxSaisis.includes('18h-21h'))
      ? 'erreur.creneauxBureau'
      : null;
  const autrePosteBureauCoche = (valeursSaisies.posteBureau ?? []).includes('autres');
  const experienceSelectionnee = valeursSaisies.experience;
  // Visible dès que le candidat a choisi une option AUTRE que "Pas d'expérience" — les 3 options
  // avec expérience, jamais 'aucune' (voir le .refine dédié, BlocDisponibilites.schema.js).
  const experienceChampsVisibles = experienceSelectionnee != null && experienceSelectionnee !== 'aucune';
  const commentConnuSelectionne = valeursSaisies.commentConnu;
  // Visible et obligatoire pour les 3 mêmes options (voir BlocDisponibilites.schema.js) :
  // Internet, Autre et Cooptation.
  const commentConnuPrecisionVisible = ['internet', 'autre', 'cooptation'].includes(commentConnuSelectionne);

  useEffect(() => {
    if (!autrePosteBureauCoche) {
      setValue('autrePosteBureauPrecision', '');
    }
  }, [autrePosteBureauCoche]);

  // Vide Lieu/Missions dès que le candidat repasse à "Pas d'expérience" (ou n'a encore rien
  // choisi) — même patron que l'effet ci-dessus (autrePosteBureauPrecision) : leur contenu ne
  // doit jamais rester en mémoire pour bloquer la validation une fois les champs masqués.
  useEffect(() => {
    if (!experienceChampsVisibles) {
      setValue('experienceLieu', '');
      setValue('experienceMissions', '');
    }
  }, [experienceChampsVisibles]);

  // Vide les créneaux déjà cochés dès que le candidat CHANGE réellement de type de poste
  // (bureau <-> hôtel) : les deux vocabulaires (Matin/Midi/Soir vs 6h-9h/9h-18h/18h-21h) n'ont pas
  // le même sens, ne doivent jamais cohabiter en mémoire (voir le .refine dédié,
  // BlocDisponibilites.schema.js). Vide aussi le tableau de postes de la famille QUITTÉE
  // (posteBureau si on bascule vers hôtel, posteHotel si on bascule vers bureau) — audit
  // 2026-08-24 : ce champ restait auparavant en mémoire (react-hook-form ne le désenregistre pas
  // tant qu'il n'est pas démonté) et repartait dans le payload de soumission avec l'autre famille
  // fraîchement cochée, faisant compter le même dossier à la fois dans Hôtellerie ET Tertiaire
  // (voir compteurHotel/compteurBureau, TableauDeBordAccueil.jsx). Le ref se réconcilie avec la
  // valeur courante au tout premier rendu : une transition undefined -> 'bureau'/'hotel' (premier
  // choix du candidat, ou remontage de ce bloc en revenant sur une étape précédente avec un
  // typePoste déjà enregistré) ne déclenche donc jamais ce reset — seul un changement qui survient
  // PENDANT que ce composant est déjà monté (l'utilisateur bascule effectivement son choix) le fait.
  const typePostePrecedentRef = useRef(typePosteSelectionne);
  useEffect(() => {
    if (typePostePrecedentRef.current != null && typePostePrecedentRef.current !== typePosteSelectionne) {
      setValue('creneaux', [], { shouldValidate: true });
      setValue(typePosteSelectionne === 'hotel' ? 'posteBureau' : 'posteHotel', [], { shouldValidate: true });
    }
    typePostePrecedentRef.current = typePosteSelectionne;
  }, [typePosteSelectionne]);

  return (
    <fieldset className="bloc-formulaire bloc-disponibilites">
      <legend>{t('disponibilites.titre')}</legend>

      {/* Type de poste recherché en tout début de bloc, juste au-dessus de "Disponible
          immédiatement" (décision utilisateur, 2026-08-17) — inchangé par ailleurs (contenu,
          validation, options Poste recherché (bureau)/(hôtel) qui restent conditionnées à ce
          choix et affichées plus bas, après Langues parlées, comme avant ce déplacement). */}
      <fieldset>
        <legend>
          {t('disponibilites.typePoste')}&nbsp;<span className="champ-obligatoire">*</span>
        </legend>
        <div className="bloc-disponibilites__options">
          <label htmlFor="typePoste-bureau">
            <input
              id="typePoste-bureau"
              type="radio"
              value="bureau"
              {...propsRadioAccessible({
                register,
                setValue,
                champ: 'typePoste',
                valeur: 'bureau',
                valeurCourante: typePosteSelectionne,
              })}
            />
            {t('disponibilites.bureau')}
          </label>
          <label htmlFor="typePoste-hotel">
            <input
              id="typePoste-hotel"
              type="radio"
              value="hotel"
              {...propsRadioAccessible({
                register,
                setValue,
                champ: 'typePoste',
                valeur: 'hotel',
                valeurCourante: typePosteSelectionne,
              })}
            />
            {t('disponibilites.hotel')}
          </label>
        </div>
      </fieldset>
      {errors.typePoste && <p role="alert">{t(errors.typePoste.message)}</p>}

      {/* « Êtes-vous étudiant ? » : EXACTEMENT le même rendu que « Disponible immédiatement »
          ci-dessous (pastilles Oui/Non, commit 42910db), mais AUCUNE réponse sélectionnée par défaut —
          réponse obligatoire (blocDisponibilitesSchema). Chaque bouton pose sa propre valeur : un choix
          désélectionne l'autre. Transmis au serveur en booléen `estEtudiant` (voir onChange plus haut). */}
      <div className="bloc-disponibilites__case-immediate">
        <span id="reponseEtudiant-label">
          {/* Espace insécable avant « ? » dans le texte français (fr.js) et avant l'astérisque :
              « étudiant ? * » jamais coupé. */}
          {t('disponibilites.etudiant')}&nbsp;<span className="champ-obligatoire">*</span>
        </span>
        <div className="bloc-disponibilites__bouton-bascule-groupe" role="group" aria-labelledby="reponseEtudiant-label">
          <button
            type="button"
            id="reponseEtudiant-oui"
            className={`bloc-disponibilites__bouton-bascule${valeursSaisies.reponseEtudiant === 'oui' ? ' actif' : ''}`}
            aria-pressed={valeursSaisies.reponseEtudiant === 'oui'}
            onClick={() => setValue('reponseEtudiant', 'oui', { shouldValidate: true, shouldTouch: true })}
          >
            {t('commun.oui')}
          </button>
          <button
            type="button"
            id="reponseEtudiant-non"
            className={`bloc-disponibilites__bouton-bascule${valeursSaisies.reponseEtudiant === 'non' ? ' actif' : ''}`}
            aria-pressed={valeursSaisies.reponseEtudiant === 'non'}
            onClick={() => setValue('reponseEtudiant', 'non', { shouldValidate: true, shouldTouch: true })}
          >
            {t('commun.non')}
          </button>
        </div>
      </div>
      {errors.reponseEtudiant && <p role="alert">{t(errors.reponseEtudiant.message)}</p>}

      {/* Paire de boutons Oui/Non (remplace le bouton bascule unique du 2026-10-01, décision
          utilisateur : un seul bouton "Disponible immédiatement" qui s'éteint au clic ne
          communiquait pas clairement qu'il fallait le désactiver pour répondre "Non" — deux choix
          explicites, mutuellement exclusifs, lèvent l'ambiguïté. Même patron aria-pressed/.actif
          que FiltreEntite.jsx, mais exclusif ici (un setValue direct sur la valeur visée, jamais
          une bascule de l'état courant) plutôt qu'un Set indépendamment cochable. */}
      <div className="bloc-disponibilites__case-immediate">
        <span id="disponibiliteImmediate-label">{t('disponibilites.disponibleImmediatement')}</span>
        <div
          className="bloc-disponibilites__bouton-bascule-groupe"
          role="group"
          aria-labelledby="disponibiliteImmediate-label"
        >
          <button
            type="button"
            className={`bloc-disponibilites__bouton-bascule${disponibleImmediatement ? ' actif' : ''}`}
            aria-pressed={disponibleImmediatement}
            onClick={() => setValue('disponibiliteImmediate', true, { shouldValidate: true })}
          >
            {t('commun.oui')}
          </button>
          <button
            type="button"
            className={`bloc-disponibilites__bouton-bascule${!disponibleImmediatement ? ' actif' : ''}`}
            aria-pressed={!disponibleImmediatement}
            onClick={() => setValue('disponibiliteImmediate', false, { shouldValidate: true })}
          >
            {t('commun.non')}
          </button>
        </div>
      </div>

      {!disponibleImmediatement && (
        <div className="bloc-disponibilites__dates">
          <div>
            <label htmlFor="dateDebut">
              {t('disponibilites.dateDebut')}&nbsp;<span className="champ-obligatoire">*</span>
            </label>
            <input id="dateDebut" type="date" {...register('dateDebut')} />
            {errors.dateDebut && <p role="alert">{t(errors.dateDebut.message)}</p>}
          </div>

          <div>
            <label htmlFor="dateFin">{t('disponibilites.dateFin')}</label>
            <input id="dateFin" type="date" {...register('dateFin')} />
            {errors.dateFin && <p role="alert">{t(errors.dateFin.message)}</p>}
          </div>
        </div>
      )}

      {/* Un seul des deux sous-blocs à la fois, selon le type de poste — jamais les deux
          ensemble, et aucun tant qu'aucun poste n'est encore sélectionné (même patron que Poste
          recherché (bureau)/(hôtel) plus bas). Les créneaux déjà cochés sont vidés à chaque
          changement réel de poste (voir l'effet dédié ci-dessus) : pas de risque de cohabitation
          entre les deux vocabulaires en mémoire. */}
      {typePosteSelectionne === 'hotel' && (
        <fieldset>
          <legend>
            Créneaux souhaités&nbsp;<span className="champ-obligatoire">*</span>
          </legend>
          <div className="bloc-disponibilites__options">
            {CRENEAUX_HOTEL.map((creneau) => (
              <label key={creneau.code} htmlFor={`creneau-${creneau.code}`}>
                <input
                  id={`creneau-${creneau.code}`}
                  type="checkbox"
                  value={creneau.code}
                  {...register('creneaux')}
                />
                {t(creneau.cle)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {typePosteSelectionne === 'bureau' && (
        <fieldset>
          <legend>
            Créneaux souhaités&nbsp;<span className="champ-obligatoire">*</span>
          </legend>
          <div className="bloc-disponibilites__options">
            {CRENEAUX_BUREAU.map((creneau) => (
              <label key={creneau.code} htmlFor={`creneau-${creneau.code}`}>
                <input
                  id={`creneau-${creneau.code}`}
                  type="checkbox"
                  value={creneau.code}
                  {...register('creneaux')}
                />
                {t(creneau.cle)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {errors.creneaux && <p role="alert">{t(errors.creneaux.message)}</p>}
      {!errors.creneaux && erreurCreneauxBureau && <p role="alert">{t(erreurCreneauxBureau)}</p>}

      <fieldset>
        <legend>
          {t('disponibilites.jours')}&nbsp;<span className="champ-obligatoire">*</span>
        </legend>
        <div className="bloc-disponibilites__options">
          {JOURS.map((jour) => (
            <label key={jour.code} htmlFor={`jour-${jour.code}`}>
              <input
                id={`jour-${jour.code}`}
                type="checkbox"
                value={jour.code}
                {...register('joursDisponibles')}
              />
              {t(jour.cle)}
              {/* Astérisque supplémentaire sur Samedi/Dimanche uniquement pour l'hôtellerie (voir
                  le .refine dédié, BlocDisponibilites.schema.js) — les autres jours restent
                  couverts par le seul astérisque générique du <legend> ("au moins un jour"). Ne
                  décoche jamais rien si le candidat repasse de Hôtel à Bureau (aucun setValue
                  ici) : seuls cet astérisque et la validation associée disparaissent. */}
              {jourWeekEndObligatoire.includes(jour.code) && <span className="champ-obligatoire">&nbsp;*</span>}
            </label>
          ))}
        </div>
      </fieldset>
      {errors.joursDisponibles && <p role="alert">{t(errors.joursDisponibles.message)}</p>}
      {!errors.joursDisponibles && erreurWeekEndHotel && <p role="alert">{t(erreurWeekEndHotel)}</p>}

      <fieldset>
        <legend>{t('disponibilites.langues')}</legend>
        <div className="bloc-disponibilites__options">
          {LANGUES.map((langue) => (
            <label key={langue.code} htmlFor={`langue-${langue.code}`}>
              <input
                id={`langue-${langue.code}`}
                type="checkbox"
                value={langue.code}
                {...register('languesParlees')}
              />
              {t(langue.cle)}
            </label>
          ))}
        </div>
      </fieldset>

      {autreLangueCochee && (
        <div className="bloc-disponibilites__champ-precision">
          <label htmlFor="autreLanguePrecision">
            {t('disponibilites.precisezLangue')}&nbsp;<span className="champ-obligatoire">*</span>
          </label>
          <input id="autreLanguePrecision" type="text" {...register('autreLanguePrecision')} />
          {errors.autreLanguePrecision && <p role="alert">{t(errors.autreLanguePrecision.message)}</p>}
        </div>
      )}

      {typePosteSelectionne === 'bureau' && (
        <>
          <fieldset>
            <legend>
              {t('disponibilites.posteBureau')}&nbsp;<span className="champ-obligatoire">*</span>
            </legend>
            <div className="bloc-disponibilites__options">
              {OPTIONS_POSTES_BUREAU.map((poste) => (
                <label key={poste.code} htmlFor={`posteBureau-${poste.code}`}>
                  <input
                    id={`posteBureau-${poste.code}`}
                    type="checkbox"
                    value={poste.code}
                    {...register('posteBureau')}
                  />
                  {t(poste.cle)}
                </label>
              ))}
            </div>
          </fieldset>
          {errors.posteBureau && <p role="alert">{t(errors.posteBureau.message)}</p>}
          {autrePosteBureauCoche && (
            <div className="bloc-disponibilites__champ-precision">
              <label htmlFor="autrePosteBureauPrecision">
                {t('disponibilites.precisezPoste')}&nbsp;<span className="champ-obligatoire">*</span>
              </label>
              <input id="autrePosteBureauPrecision" type="text" {...register('autrePosteBureauPrecision')} />
              {errors.autrePosteBureauPrecision && <p role="alert">{t(errors.autrePosteBureauPrecision.message)}</p>}
            </div>
          )}
        </>
      )}

      {typePosteSelectionne === 'hotel' && (
        <>
          <fieldset>
            <legend>
              {t('disponibilites.posteHotel')}&nbsp;<span className="champ-obligatoire">*</span>
            </legend>
            <div className="bloc-disponibilites__options">
              {OPTIONS_POSTES_HOTEL.map((poste) => (
                <label key={poste.code} htmlFor={`posteHotel-${poste.code}`}>
                  <input
                    id={`posteHotel-${poste.code}`}
                    type="checkbox"
                    value={poste.code}
                    {...register('posteHotel')}
                  />
                  {t(poste.cle)}
                </label>
              ))}
            </div>
          </fieldset>
          {errors.posteHotel && <p role="alert">{t(errors.posteHotel.message)}</p>}
        </>
      )}

      {/* Expérience — même style boutons radio que Type de poste recherché/Comment nous
          avez-vous connu ci-dessus (choix unique garanti nativement, pas des cases à cocher).
          Placé après Poste recherché (bureau)/(hôtel), avant Comment nous avez-vous connu, quel
          que soit le typePoste (jamais conditionné par lui, contrairement aux blocs postes). */}
      <fieldset>
        <legend>
          {t('disponibilites.experience')}&nbsp;<span className="champ-obligatoire">*</span>
        </legend>
        <div className="bloc-disponibilites__options">
          {EXPERIENCE.map((option) => (
            <label key={option.code} htmlFor={`experience-${option.code}`}>
              <input
                id={`experience-${option.code}`}
                type="radio"
                value={option.code}
                {...propsRadioAccessible({
                  register,
                  setValue,
                  champ: 'experience',
                  valeur: option.code,
                  valeurCourante: experienceSelectionnee,
                })}
              />
              {t(option.cle)}
            </label>
          ))}
        </div>
      </fieldset>
      {errors.experience && <p role="alert">{t(errors.experience.message)}</p>}

      {experienceChampsVisibles && (
        <>
          <div className="bloc-disponibilites__champ-precision bloc-disponibilites__champ-precision--large">
            <label htmlFor="experienceLieu">
              {t('disponibilites.experienceLieu')}&nbsp;<span className="champ-obligatoire">*</span>
            </label>
            <input id="experienceLieu" type="text" {...register('experienceLieu')} />
            {errors.experienceLieu && <p role="alert">{t(errors.experienceLieu.message)}</p>}
          </div>
          <div className="bloc-disponibilites__champ-precision bloc-disponibilites__champ-precision--empile">
            <label htmlFor="experienceMissions">
              {t('disponibilites.experienceMissions')}&nbsp;<span className="champ-obligatoire">*</span>
            </label>
            <textarea id="experienceMissions" rows={3} {...register('experienceMissions')} />
            {errors.experienceMissions && <p role="alert">{t(errors.experienceMissions.message)}</p>}
          </div>
        </>
      )}

      <fieldset>
        <legend>
          {t('disponibilites.commentConnu')}&nbsp;<span className="champ-obligatoire">*</span>
        </legend>
        <div className="bloc-disponibilites__options">
          {COMMENT_CONNU.map((option) => (
            <label key={option.code} htmlFor={`commentConnu-${option.code}`}>
              <input
                id={`commentConnu-${option.code}`}
                type="radio"
                value={option.code}
                {...propsRadioAccessible({
                  register,
                  setValue,
                  champ: 'commentConnu',
                  valeur: option.code,
                  valeurCourante: commentConnuSelectionne,
                })}
              />
              {t(option.cle)}
            </label>
          ))}
        </div>
      </fieldset>
      {errors.commentConnu && <p role="alert">{t(errors.commentConnu.message)}</p>}

      {commentConnuPrecisionVisible && (
        <div className="bloc-disponibilites__champ-precision">
          <label htmlFor="commentConnuPrecision">
            {t('disponibilites.precisez')}&nbsp;<span className="champ-obligatoire">*</span>
          </label>
          <input id="commentConnuPrecision" type="text" {...register('commentConnuPrecision')} />
          {errors.commentConnuPrecision && <p role="alert">{t(errors.commentConnuPrecision.message)}</p>}
        </div>
      )}
    </fieldset>
  );
}
