import { useState } from 'react';
import { verifierSalarieDansPegase } from '../../services/dpaeService';
import './VerificationPegase.css';

const FORMAT_DATE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const formaterNaissance = (date) => (date ? new Date(`${date}T00:00:00`).toLocaleDateString('fr-FR') : 'non renseignée');

// Liste des fiches Pégase correspondantes : nom, prénom, date de naissance, agence, identifiant. Jamais de NIR.
export function ListeCorrespondancesPegase({ correspondances, actionLibelle, onAction, desactiver = false, choisie = null }) {
  return (
    <ul className="verification-pegase__liste">
      {correspondances.map((fiche) => (
        <li key={fiche.id} className="verification-pegase__fiche">
          <div>
            <strong>
              {fiche.nom} {fiche.prenom}
            </strong>
            <span>
              Né(e) le {formaterNaissance(fiche.dateNaissance)} · Agence : {fiche.agence ?? 'non renseignée'} · Identifiant Pégase : {fiche.id}
            </span>
            <span className="verification-pegase__motif">{fiche.motif}</span>
          </div>
          {actionLibelle && (
            <button type="button" onClick={() => onAction(fiche)} disabled={desactiver || choisie === fiche.id}>
              {choisie === fiche.id ? 'Fiche retenue' : actionLibelle}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

// Bloc « Vérification Pégase » du formulaire DPAE (création et modification) : le bouton interroge la
// base Pégase concernée (lecture seule). Facultatif : ne bloque jamais l'enregistrement. `verification` :
// dernière vérification (réponse du serveur), `onVerifie` la remonte au formulaire. `onChoisir(fiche)` :
// « C'est cette personne » (absent pour le Tertiaire : le rattachement se fait à la validation).
export default function VerificationPegase({ nom, prenom, candidatId, division, demandeId, verification, onVerifie, onChoisir, pegasePersonnelIdChoisi }) {
  const [enCours, setEnCours] = useState(false);
  const peutVerifier = nom.trim() !== '' && prenom.trim() !== '' && !enCours;
  // Entité de la demande, toujours envoyée (même avant le premier enregistrement) : sans candidat lié, elle
  // désigne la base Pégase. Toute entité autre que Tertiaire relève de l'Hôtellerie, comme pour les demandes.
  const entite = division === 'tertiaire' ? 'tertiaire' : 'hotellerie';

  const verifier = async () => {
    setEnCours(true);
    try {
      onVerifie(await verifierSalarieDansPegase({ salarieNom: nom.trim(), salariePrenom: prenom.trim(), candidatId, division: entite, demandeId }));
    } catch {
      onVerifie({ verificationId: null, resultat: 'indisponible', correspondances: [], dateVerification: new Date().toISOString() });
    } finally {
      setEnCours(false);
    }
  };

  const resultat = verification?.resultat;
  const nombre = verification?.correspondances?.length ?? 0;

  return (
    <div className="verification-pegase">
      <div className="verification-pegase__entete">
        <strong>Vérification Pégase</strong>
        <button type="button" onClick={verifier} disabled={!peutVerifier}>
          {enCours ? 'Vérification…' : 'Vérifier dans Pégase'}
        </button>
      </div>

      {resultat === 'aucun' && <p className="verification-pegase__resultat verification-pegase__resultat--aucun">Aucun salarié identique trouvé dans Pégase.</p>}
      {resultat === 'trouve' && (
        <>
          <p className="verification-pegase__resultat verification-pegase__resultat--trouve">
            {nombre} salarié(s) correspondant(s) trouvé(s) dans Pégase{verification.libelleBase ? ` (base ${verification.libelleBase})` : ''}.
          </p>
          <ListeCorrespondancesPegase
            correspondances={verification.correspondances}
            actionLibelle={onChoisir ? 'C’est cette personne' : null}
            onAction={onChoisir}
            choisie={pegasePersonnelIdChoisi}
          />
        </>
      )}
      {resultat === 'indisponible' && verification.nonConfigure && (
        <p className="verification-pegase__resultat verification-pegase__resultat--indisponible">Pégase n’est pas configuré dans cet environnement.</p>
      )}
      {resultat === 'indisponible' && !verification.nonConfigure && (
        <p className="verification-pegase__resultat verification-pegase__resultat--indisponible">
          Vérification impossible : Pégase ne répond pas. Vous pouvez enregistrer la demande quand même.
        </p>
      )}
      {resultat === 'indisponible' && !verification.nonConfigure && verification.message && <p className="verification-pegase__date">{verification.message}</p>}
      {verification?.dateVerification && <p className="verification-pegase__date">Dernière vérification : {FORMAT_DATE.format(new Date(verification.dateVerification))}</p>}
    </div>
  );
}
