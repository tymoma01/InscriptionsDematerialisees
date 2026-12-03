import NoticeRgpdComplete from '../../core/rgpd/NoticeRgpdComplete';
import './Confidentialite.css';

// Page publique (sans authentification) de la notice d'information RGPD : URL stable /confidentialite, citée
// dans les emails envoyés aux candidats.
export default function Confidentialite() {
  return (
    <main className="page-confidentialite">
      <NoticeRgpdComplete niveauTitre={1} />
    </main>
  );
}
