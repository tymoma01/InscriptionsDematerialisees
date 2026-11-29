import { useEffect } from 'react';
import './ModaleConfirmationDpae.css';

// Fenêtre de confirmation commune aux actions sur une demande DPAE (valider, rejeter, mettre en
// attente, renvoyer à l'inspecteur, transmettre à la RH, classer sans suite) : un titre, « Annuler » /
// « Confirmer ». Aucun champ de saisie : la traçabilité passe par les notes. Jamais window.confirm.
//
// Échap et clic en dehors de la fenêtre = « Annuler », sauf pendant l'envoi. Une erreur du serveur
// s'affiche ici, la fenêtre restant ouverte.
// `variante` : 'rejet' (rouge) | 'attente' (violet) | 'validation' (vert) | 'classement' (ambre) | 'reactivation' | 'traitement' (bleu) — couleur du bouton.
// `description` : phrase facultative sous le titre (ex. où repart une demande réactivée).
// `champMotif` facultatif : { libelle, valeur, onChanger } — zone de saisie du motif (renvoi au formateur).
export default function ModaleConfirmationDpae({ titre, description, onConfirmer, onAnnuler, enCours, erreur, variante = 'validation', champMotif = null }) {
  useEffect(() => {
    const surTouche = (evenement) => {
      if (evenement.key === 'Escape' && !enCours) onAnnuler();
    };
    document.addEventListener('keydown', surTouche);
    return () => document.removeEventListener('keydown', surTouche);
  }, [enCours, onAnnuler]);

  const confirmer = (evenement) => {
    evenement.preventDefault();
    if (enCours) return;
    onConfirmer();
  };

  return (
    <div
      className="modale-confirmation-dpae__fond"
      // Clic sur le fond seulement (pas sur un élément de la fenêtre, dont les clics remontent ici).
      onClick={(evenement) => {
        if (evenement.target === evenement.currentTarget && !enCours) onAnnuler();
      }}
    >
      <div className={`modale-confirmation-dpae modale-confirmation-dpae--${variante}`} role="dialog" aria-modal="true" aria-labelledby="titre-confirmation-dpae">
        <h2 id="titre-confirmation-dpae">{titre}</h2>
        <form onSubmit={confirmer}>
          {description && <p className="modale-confirmation-dpae__description">{description}</p>}

          {champMotif && (
            <label className="modale-confirmation-dpae__motif">
              <span>{champMotif.libelle}</span>
              <textarea rows={4} maxLength={1000} value={champMotif.valeur} onChange={(evenement) => champMotif.onChanger(evenement.target.value)} disabled={enCours} />
            </label>
          )}

          {erreur && <p role="alert">{erreur}</p>}

          <div className="modale-confirmation-dpae__actions">
            <button type="button" onClick={onAnnuler} disabled={enCours}>
              Annuler
            </button>
            <button type="submit" disabled={enCours} autoFocus>
              {enCours ? 'Confirmation…' : 'Confirmer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
