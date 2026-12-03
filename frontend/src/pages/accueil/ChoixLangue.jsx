import { LANGUES } from '../../core/i18n/langues';
import { traduire } from '../../core/i18n/LangueContext';
import './ChoixLangue.css';

// Premier écran de la tablette : le candidat choisit la langue du formulaire avant toute saisie.
// Chaque bouton porte le nom de la langue écrit dans cette langue, et `lang` pour que le
// navigateur (et un lecteur d'écran) la reconnaisse. Le titre est répété en français et en anglais.
export default function ChoixLangue({ onChoisir }) {
  return (
    <section className="choix-langue" aria-labelledby="choix-langue-titre">
      <h1 id="choix-langue-titre" className="choix-langue__titre">
        {traduire('fr', 'langue.titre')}
        <span className="choix-langue__sous-titre" lang="en">
          {traduire('en', 'langue.titre')}
        </span>
      </h1>
      <div className="choix-langue__grille">
        {LANGUES.map((langue) => (
          <button
            key={langue.code}
            type="button"
            lang={langue.code}
            className="choix-langue__bouton"
            onClick={() => onChoisir(langue.code)}
          >
            {langue.nom}
          </button>
        ))}
      </div>
    </section>
  );
}
