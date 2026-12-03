import { useState } from 'react';
import { retirerAccordVivier } from '../../services/dossierService';
import { DATE_EN_VIGUEUR_NOTICE_RGPD, LIBELLES_SOURCE_VIVIER } from '../referentiels/noticeRgpd';
import { BadgePositifNeutre, Ligne, formaterDate } from './elementsInformationsInscription';

// Protection des données de la fiche dossier : dernier choix du candidat sur la case vivier (aucun choix = hors
// vivier), bouton de retrait de l'accord et, pour les dossiers antérieurs à la notice, l'ancien choix en lecture
// seule. L'ancien choix ne vaut pas accord pour le vivier : son texte ne portait pas sur la conservation du profil.
export default function SectionVivier({ dossierId, vivier, ancienChoix, peutRetirer, onRetire }) {
  const [confirmation, setConfirmation] = useState(false);
  const [enCours, setEnCours] = useState(false);
  const [erreur, setErreur] = useState(null);
  const dansLeVivier = vivier?.accepte === true;
  const ancienRenseigne = ancienChoix?.consentementDiffusion === 'autorise' || ancienChoix?.consentementDiffusion === 'refuse';

  const retirer = async () => {
    setEnCours(true);
    setErreur(null);
    try {
      onRetire(await retirerAccordVivier(dossierId));
      setConfirmation(false);
    } catch (erreurRequete) {
      setErreur(erreurRequete.response?.data?.erreur ?? "Impossible d'enregistrer le retrait.");
    } finally {
      setEnCours(false);
    }
  };

  return (
    <>
      <h4 className="informations-inscription__sous-titre">Protection des données</h4>
      <div className="informations-inscription__grille-deux">
        <div className="informations-inscription__ligne">
          <span className="informations-inscription__libelle">Vivier (conservation du profil 6 mois)</span>
          <BadgePositifNeutre positif={dansLeVivier} libellePositif="Oui" libelleNeutre="Non" />
        </div>
        <Ligne libelle="Choix enregistré le" valeur={vivier ? formaterDate(vivier.horodatage) : 'Aucun choix enregistré'} />
        {vivier && <Ligne libelle="Origine" valeur={LIBELLES_SOURCE_VIVIER[vivier.source] ?? vivier.source} />}
        {vivier && <Ligne libelle="Version de la notice" valeur={vivier.versionNotice} />}
      </div>

      {dansLeVivier && peutRetirer && (
        <div className="informations-inscription__retrait-vivier">
          {confirmation ? (
            <>
              <span>Le candidat retire son accord pour le vivier ?</span>
              <button type="button" onClick={retirer} disabled={enCours}>
                Confirmer le retrait
              </button>
              <button type="button" onClick={() => setConfirmation(false)} disabled={enCours}>
                Annuler
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirmation(true)}>
              Enregistrer le retrait de l&apos;accord
            </button>
          )}
          {erreur && <p role="alert">{erreur}</p>}
        </div>
      )}

      {ancienRenseigne && (
        <>
          <h4 className="informations-inscription__sous-titre">
            Ancien formulaire (avant la notice du {DATE_EN_VIGUEUR_NOTICE_RGPD})
          </h4>
          <div className="informations-inscription__grille-deux">
            <Ligne libelle="Choix" valeur={ancienChoix.consentementDiffusion === 'autorise' ? "J'autorise" : "Je n'autorise pas"} />
            <Ligne libelle="Signé le" valeur={formaterDate(ancienChoix.dateSignature)} />
          </div>
        </>
      )}
    </>
  );
}
