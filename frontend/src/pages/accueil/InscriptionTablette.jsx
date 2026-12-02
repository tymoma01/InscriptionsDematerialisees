import { useEffect, useState } from 'react';
import FormulaireInscription from '../../core/formulaire/FormulaireInscription';
import { obtenirConfigurationFormulaire } from '../../services/candidatService';
import ConfirmationInscription from './ConfirmationInscription';
import logoAccecit from '../../assets/logo-accecit-blanc.png';
import iconeAccecitHotellerie from '../../assets/icone-accecit-hotellerie.png';
import iconeAccecitTertiaire from '../../assets/icone-accecit-tertiaire.png';
import PiedDePageFormulaire from './PiedDePageFormulaire';
import FiligraneFormulaire from './FiligraneFormulaire';
import ChoixLangue from './ChoixLangue';
import { LangueProvider, traduire } from '../../core/i18n/LangueContext';
import { LANGUES, LANGUE_PAR_DEFAUT } from '../../core/i18n/langues';
import './InscriptionTablette.css';

// Logos des sous-marques : icône (image) + texte (HTML) plutôt qu'un unique visuel figé, pour
// pouvoir adapter la couleur du texte au fond de l'en-tête (voir InscriptionTablette.css) sans
// dépendre d'une déclinaison de couleur préexistante côté site officiel.
function LogoSousMarque({ icone, nom }) {
  return (
    <div className="page-inscription-tablette__logo-marque">
      <img className="page-inscription-tablette__logo-marque-icone" src={icone} alt="" />
      <div className="page-inscription-tablette__logo-marque-texte">
        <span className="page-inscription-tablette__logo-marque-nom">ACCECIT</span>
        <span className="page-inscription-tablette__logo-marque-sous-nom">{nom}</span>
      </div>
    </div>
  );
}

// Page accueil tablette : instancie le moteur de formulaire avec la config de l'entité, résolue
// côté serveur (GET /api/candidats/formulaire-config, via entiteContext) — plus de config figée
// pour ACCECIT ici, voir Modularité, CLAUDE.md.
export default function InscriptionTablette() {
  // Une fois renseigné (voir onInscriptionReussie ci-dessous), l'écran de confirmation remplace
  // le formulaire — la mention "* Champs obligatoires" n'a plus lieu d'être une fois
  // l'inscription terminée, elle ne doit donc apparaître que dans la branche formulaire.
  const [dossierIdConfirmation, setDossierIdConfirmation] = useState(null);

  // null tant que la config n'a pas encore été récupérée — sert de garde d'affichage ci-dessous,
  // même patron que blocsQuestionnaire dans GrilleEvaluation.jsx.
  const [configBlocs, setConfigBlocs] = useState(null);
  const [erreurConfig, setErreurConfig] = useState(false);

  // null tant que le candidat n'a pas choisi : l'écran de choix de langue précède le formulaire.
  // Le changer en cours de saisie ne perd rien, les valeurs vivent dans le moteur du formulaire.
  const [langue, setLangue] = useState(null);
  const t = (cle, params) => traduire(langue ?? LANGUE_PAR_DEFAUT, cle, params);

  useEffect(() => {
    let annule = false;
    obtenirConfigurationFormulaire()
      .then((blocs) => {
        if (!annule) setConfigBlocs(blocs);
      })
      .catch(() => {
        if (!annule) setErreurConfig(true);
      });
    return () => {
      annule = true;
    };
  }, []);

  // DEV UNIQUEMENT — À RETIRER une fois inutile : ?apercu_confirmation=<dossierId> affiche
  // directement l'écran de confirmation avec ce dossierId, sans passer par une inscription
  // réelle. Utile pour prévisualiser cet écran quand la soumission échoue pour une raison
  // indépendante du front (ex. secret Key Vault nir-hmac-key pas encore créé côté infra).
  // Exemple : http://localhost:5173/?apercu_confirmation=52
  useEffect(() => {
    const dossierIdApercu = new URLSearchParams(window.location.search).get('apercu_confirmation');
    if (dossierIdApercu) setDossierIdConfirmation(dossierIdApercu);
  }, []);

  return (
    <main className="page-inscription-tablette" lang={langue ?? LANGUE_PAR_DEFAUT}>
      <FiligraneFormulaire />
      <header className="page-inscription-tablette__entete">
        <div className="page-inscription-tablette__entete-contenu">
          <img
            className="page-inscription-tablette__logo"
            src={logoAccecit}
            alt="ACCECIT — Nettoyage à visage humain"
          />
          <div className="page-inscription-tablette__logos-marques">
            <LogoSousMarque icone={iconeAccecitHotellerie} nom="Hôtellerie" />
            <LogoSousMarque icone={iconeAccecitTertiaire} nom="Tertiaire" />
          </div>
        </div>
      </header>
      <div className="page-inscription-tablette__contenu">
        <LangueProvider langue={langue ?? LANGUE_PAR_DEFAUT}>
          {dossierIdConfirmation ? (
            <ConfirmationInscription dossierId={dossierIdConfirmation} />
          ) : !langue ? (
            <ChoixLangue onChoisir={setLangue} />
          ) : (
            <>
              <div className="page-inscription-tablette__titre">
                <h1>{t('page.titre')}</h1>
                <label className="page-inscription-tablette__langue">
                  {t('langue.libelle')}
                  <select value={langue} onChange={(evenement) => setLangue(evenement.target.value)}>
                    {LANGUES.map((option) => (
                      <option key={option.code} value={option.code} lang={option.code}>
                        {option.nom}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="page-inscription-tablette__mention-obligatoire">{t('page.champsObligatoires')}</p>
              {erreurConfig && <p role="alert">{t('page.erreurChargement')}</p>}
              {!erreurConfig && !configBlocs && <p>{t('page.chargement')}</p>}
              {configBlocs && (
                <FormulaireInscription
                  configBlocs={configBlocs}
                  onInscriptionReussie={({ dossierId }) => setDossierIdConfirmation(dossierId)}
                />
              )}
            </>
          )}
        </LangueProvider>
      </div>
      <PiedDePageFormulaire />
    </main>
  );
}
