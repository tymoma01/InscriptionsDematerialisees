import './FiltreConsentementRgpd.css';

// Filtre « Consentement RGPD » de Dossiers candidats (Admin et RH seulement) : deux pastilles à bascule,
// « Autorise » et « N'autorise pas », avec leurs compteurs. Un second clic sur la pastille active revient à la
// liste complète. Composant d'affichage seul : filtrage dans core/dossier/filtrerDossiers.js, compteurs et état
// dans la page (chaque compteur ignore son propre filtre et tient compte des autres).
export default function FiltreConsentementRgpd({ consentementFiltre, onBasculer, compteurAutorise, compteurRefuse }) {
  return (
    <div className="filtre-consentement-rgpd" role="group" aria-label="Filtrer par consentement RGPD">
      <span className="filtre-consentement-rgpd__titre">Consentement RGPD</span>
      <div className="filtre-consentement-rgpd__pastilles">
        <button
          type="button"
          data-consentement="autorise"
          className={consentementFiltre === 'autorise' ? 'actif' : ''}
          aria-pressed={consentementFiltre === 'autorise'}
          onClick={() => onBasculer('autorise')}
        >
          Autorise <strong>({compteurAutorise})</strong>
        </button>
        <button
          type="button"
          data-consentement="refuse"
          className={consentementFiltre === 'refuse' ? 'actif' : ''}
          aria-pressed={consentementFiltre === 'refuse'}
          onClick={() => onBasculer('refuse')}
        >
          N&rsquo;autorise pas <strong>({compteurRefuse})</strong>
        </button>
      </div>
    </div>
  );
}
