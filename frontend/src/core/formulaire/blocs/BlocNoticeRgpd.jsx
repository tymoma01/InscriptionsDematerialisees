import { useEffect, useState } from 'react';
import NoticeRgpdComplete from '../../rgpd/NoticeRgpdComplete';
import { NOTICE_RGPD_VERSION, LIBELLE_CASE_VIVIER } from '../../referentiels/noticeRgpd';
import './BlocNoticeRgpd.css';

// Notice d'information RGPD (version courte, notice complète dépliable) et case facultative du vivier. Le
// traitement de la candidature ne repose pas sur un consentement : le bloc est toujours valide, case cochée ou non.
// La notice complète se déplie sur place plutôt que d'ouvrir /confidentialite : quitter la page sur la tablette
// ferait perdre la saisie, qui ne vit qu'en mémoire.
export default function BlocNoticeRgpd({ valeurs, onChange, onValiditeChange }) {
  const [vivierAccepte, setVivierAccepte] = useState(valeurs?.vivierAccepte === true);
  const [noticeOuverte, setNoticeOuverte] = useState(false);

  useEffect(() => {
    onChange({ vivierAccepte, versionNotice: NOTICE_RGPD_VERSION });
  }, [vivierAccepte]);

  useEffect(() => {
    onValiditeChange(true);
  }, []);

  return (
    <fieldset className="bloc-formulaire bloc-notice-rgpd">
      <legend>Protection de vos données personnelles</legend>

      <p>
        Les informations recueillies dans ce formulaire sont nécessaires à l&apos;étude de votre candidature et à la
        recherche de missions ou d&apos;emplois correspondant à votre profil. Elles sont traitées par ACCECIT et par les
        seuls collaborateurs habilités en charge du recrutement. Lorsque c&apos;est nécessaire, votre profil peut être
        communiqué aux entreprises clientes intéressées par votre candidature. Votre pièce d&apos;identité, votre numéro
        de sécurité sociale et votre RIB sont demandés dès l&apos;inscription, pour vérifier votre identité et votre
        autorisation de travail et pouvoir vous déclarer sans délai si une mission vous est proposée ; ils ne sont
        jamais communiqués aux entreprises clientes.
      </p>
      <p>
        Vos données sont conservées pendant la durée nécessaire au traitement de votre candidature. Si vous n&apos;êtes
        pas recruté(e), elles sont supprimées un mois après notre dernier contact, sauf si vous acceptez ci-dessous
        qu&apos;elles soient conservées pendant six mois à compter de notre dernier contact afin de vous proposer de
        nouvelles opportunités.
      </p>
      <p>
        Vous disposez d&apos;un droit d&apos;accès, de rectification, d&apos;effacement, de limitation et
        d&apos;opposition, ainsi que du droit de retirer votre accord à tout moment. Vous pouvez introduire une
        réclamation auprès de la CNIL.{' '}
        <button
          type="button"
          className="bloc-notice-rgpd__lien"
          aria-expanded={noticeOuverte}
          aria-controls="notice-rgpd-complete"
          onClick={() => setNoticeOuverte((ouverte) => !ouverte)}
        >
          {noticeOuverte ? 'Masquer la notice complète' : 'Lire la notice complète'}
        </button>
      </p>

      {noticeOuverte && (
        <div id="notice-rgpd-complete" className="bloc-notice-rgpd__complete">
          <NoticeRgpdComplete niveauTitre={3} />
        </div>
      )}

      <label className="bloc-notice-rgpd__case" htmlFor="vivierAccepte">
        <input
          id="vivierAccepte"
          type="checkbox"
          checked={vivierAccepte}
          onChange={(evenement) => setVivierAccepte(evenement.target.checked)}
        />
        {LIBELLE_CASE_VIVIER}
      </label>
    </fieldset>
  );
}
