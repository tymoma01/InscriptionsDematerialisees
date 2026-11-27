import { useEffect, useState } from 'react';
import './ModaleConfirmationDpae.css';
import './ModaleChoixPegase.css';

const formaterNaissance = (date) => (date ? new Date(`${date}T00:00:00`).toLocaleDateString('fr-FR') : 'non renseignée');

// Fiches Pégase correspondantes : nom, prénom, date de naissance, agence, matricule. Jamais de NIR.
function ListeCorrespondancesPegase({ correspondances, actionLibelle, onAction, desactiver }) {
  return (
    <ul className="choix-pegase__liste">
      {correspondances.map((fiche) => (
        <li key={fiche.id} className="choix-pegase__fiche">
          <div>
            <strong>
              {fiche.nom} {fiche.prenom}
            </strong>
            <span>
              Né(e) le {formaterNaissance(fiche.dateNaissance)} · Agence : {fiche.agence ?? 'non renseignée'} · Matricule Pégase : {fiche.matricule ?? 'non renseigné'}
            </span>
            <span className="choix-pegase__motif">{fiche.motif}</span>
          </div>
          <button type="button" onClick={() => onAction(fiche)} disabled={desactiver}>
            {actionLibelle}
          </button>
        </li>
      ))}
    </ul>
  );
}

// Fenêtre ouverte à la validation d'une nouvelle embauche quand le serveur a trouvé une fiche identique dans
// Pégase (`pegase_correspondance`) ou n'a pas pu vérifier (`pegase_indisponible`). « Annuler » : la demande
// n'est pas validée. « Utiliser cette fiche » : aucune création, l'identifiant existant est rattaché.
// « Créer quand même » demande une confirmation avant d'être envoyé.
export default function ModaleChoixPegase({ choix, onUtiliser, onCreer, onValiderSansVerification, onAnnuler, enCours, erreur }) {
  const [confirmationCreation, setConfirmationCreation] = useState(false);
  const indisponible = choix.code === 'pegase_indisponible';

  useEffect(() => {
    const surTouche = (evenement) => {
      if (evenement.key === 'Escape' && !enCours) onAnnuler();
    };
    document.addEventListener('keydown', surTouche);
    return () => document.removeEventListener('keydown', surTouche);
  }, [enCours, onAnnuler]);

  return (
    <div className="modale-confirmation-dpae__fond">
      <div className="modale-confirmation-dpae modale-confirmation-dpae--attente" role="dialog" aria-modal="true" aria-labelledby="titre-choix-pegase" style={{ maxWidth: '42rem' }}>
        <h2 id="titre-choix-pegase">{indisponible ? 'Vérification Pégase impossible' : 'Un salarié identique existe déjà dans Pégase'}</h2>
        <div className="modale-confirmation-dpae__corps">
          {indisponible && choix.nonConfigure && <p>Pégase n’est pas configuré dans cet environnement : la vérification n’a pas pu être faite. Vous pouvez valider quand même.</p>}
          {indisponible && !choix.nonConfigure && <p>Pégase ne répond pas : la vérification n’a pas pu être faite. Vous pouvez valider quand même, la création suivra le circuit habituel (suivi et relance).</p>}

          {!indisponible && !confirmationCreation && (
            <>
              <p>Base {choix.libelleBase}. Choisissez la fiche à utiliser, ou créez une nouvelle fiche.</p>
              <ListeCorrespondancesPegase correspondances={choix.correspondances} actionLibelle="Utiliser cette fiche" onAction={(fiche) => onUtiliser(fiche.id)} desactiver={enCours} />
            </>
          )}

          {!indisponible && confirmationCreation && (
            <p>
              Confirmez-vous la création d’une nouvelle fiche dans Pégase, alors que la fiche n° {choix.correspondances.map((fiche) => fiche.id).join(', ')} existe déjà ? Ce choix sera tracé.
            </p>
          )}

          {erreur && <p role="alert">{erreur}</p>}

          <div className="modale-confirmation-dpae__actions">
            <button type="button" onClick={onAnnuler} disabled={enCours}>
              Annuler
            </button>
            {indisponible && (
              <button type="button" onClick={onValiderSansVerification} disabled={enCours}>
                {enCours ? 'Validation…' : 'Valider quand même'}
              </button>
            )}
            {!indisponible && !confirmationCreation && (
              <button type="button" onClick={() => setConfirmationCreation(true)} disabled={enCours}>
                Créer quand même
              </button>
            )}
            {!indisponible && confirmationCreation && (
              <>
                <button type="button" onClick={() => setConfirmationCreation(false)} disabled={enCours}>
                  Retour
                </button>
                <button type="button" onClick={onCreer} disabled={enCours}>
                  {enCours ? 'Validation…' : 'Confirmer la création'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
