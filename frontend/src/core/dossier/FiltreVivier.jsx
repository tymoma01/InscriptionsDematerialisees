import './FiltreVivier.css';

// Filtre « Vivier » de Dossiers candidats (Admin et RH seulement) : deux pastilles à bascule, « Oui » (accord pour la
// conservation du profil six mois) et « Non », avec leurs compteurs. Un second clic sur la pastille active revient à
// la liste complète. Composant d'affichage seul : filtrage dans core/dossier/filtrerDossiers.js, compteurs et état
// dans la page (chaque compteur ignore son propre filtre et tient compte des autres).
export default function FiltreVivier({ vivierFiltre, onBasculer, compteurOui, compteurNon }) {
  return (
    <div className="filtre-vivier" role="group" aria-label="Filtrer par vivier">
      <span className="filtre-vivier__titre">Vivier</span>
      <div className="filtre-vivier__pastilles">
        <button
          type="button"
          data-vivier="oui"
          className={vivierFiltre === 'oui' ? 'actif' : ''}
          aria-pressed={vivierFiltre === 'oui'}
          onClick={() => onBasculer('oui')}
        >
          Oui <strong>({compteurOui})</strong>
        </button>
        <button
          type="button"
          data-vivier="non"
          className={vivierFiltre === 'non' ? 'actif' : ''}
          aria-pressed={vivierFiltre === 'non'}
          onClick={() => onBasculer('non')}
        >
          Non <strong>({compteurNon})</strong>
        </button>
      </div>
    </div>
  );
}
