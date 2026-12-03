import { NOTICE_RGPD_VERSION, DATE_EN_VIGUEUR_NOTICE_RGPD } from '../referentiels/noticeRgpd';
import './NoticeRgpd.css';

// Notice d'information complète (art. 13 RGPD), affichée dans le formulaire (« Lire la notice complète ») et sur la
// page publique /confidentialite. La date d'entrée en vigueur vient de core/referentiels/noticeRgpd.js.
export default function NoticeRgpdComplete({ niveauTitre = 2 }) {
  const Titre = `h${niveauTitre}`;
  const SousTitre = `h${niveauTitre + 1}`;
  return (
    <article className="notice-rgpd">
      <Titre>Notice d&apos;information sur le traitement des données personnelles des candidats</Titre>
      <p className="notice-rgpd__version">
        Version {NOTICE_RGPD_VERSION}, en vigueur au {DATE_EN_VIGUEUR_NOTICE_RGPD}
      </p>

      <SousTitre>1. Responsable du traitement</SousTitre>
      <p>
        ACCECIT, SAS au capital de 22 867,35 €, immatriculée au RCS de Créteil sous le numéro 401 722 012, dont le
        siège social est situé 47 avenue Paul Vaillant Couturier, 94250 Gentilly, représentée par Florence Venisse,
        Présidente.
        <br />
        Contact : inscriptions@accecit.com.
      </p>

      <SousTitre>2. Délégué à la protection des données (DPO)</SousTitre>
      <p>
        ACCECIT n&apos;a pas désigné de délégué à la protection des données. Pour toute question relative à vos données,
        contactez : paris@accecit.com.
      </p>

      <SousTitre>3. Pourquoi nous traitons vos données et sur quelle base légale</SousTitre>
      <table className="notice-rgpd__tableau">
        <thead>
          <tr>
            <th scope="col">Finalité</th>
            <th scope="col">Base légale (art. 6 RGPD)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Étudier votre candidature, apprécier votre capacité à occuper un emploi et vos aptitudes professionnelles
            </td>
            <td>Mesures précontractuelles prises à votre demande (art. 6.1.b)</td>
          </tr>
          <tr>
            <td>
              Rechercher des missions ou emplois correspondant à votre profil et vous présenter aux entreprises clientes
              intéressées
            </td>
            <td>Mesures précontractuelles prises à votre demande (art. 6.1.b)</td>
          </tr>
          <tr>
            <td>
              Organiser les entretiens, tests et échanges liés à votre candidature (prises de rendez-vous, rappels par
              email ou SMS)
            </td>
            <td>Mesures précontractuelles (art. 6.1.b)</td>
          </tr>
          <tr>
            <td>
              Vérifier votre identité et votre autorisation de travail dès l&apos;inscription, et préparer les
              formalités d&apos;embauche (pièce d&apos;identité, numéro de sécurité sociale, coordonnées bancaires) pour
              pouvoir vous proposer une mission sans délai
            </td>
            <td>
              Mesures précontractuelles prises à votre demande (art. 6.1.b) et préparation d&apos;une obligation légale
              (art. 6.1.c)
            </td>
          </tr>
          <tr>
            <td>
              Réaliser les formalités d&apos;embauche si vous êtes recruté(e) : déclaration préalable à l&apos;embauche
              (DPAE), vérification de l&apos;autorisation de travail, déclarations sociales
            </td>
            <td>Obligation légale (art. 6.1.c)</td>
          </tr>
          <tr>
            <td>Conserver votre profil pendant six mois pour vous proposer de futures opportunités</td>
            <td>Votre consentement (art. 6.1.a), que vous pouvez retirer à tout moment</td>
          </tr>
          <tr>
            <td>Assurer la sécurité du service et conserver la preuve de vos choix (journalisation, horodatage)</td>
            <td>
              Intérêt légitime d&apos;ACCECIT (art. 6.1.f) : sécuriser ses systèmes et pouvoir démontrer sa conformité
            </td>
          </tr>
        </tbody>
      </table>

      <SousTitre>4. Données obligatoires et facultatives</SousTitre>
      <p>
        Les champs marqués d&apos;un astérisque sont nécessaires à l&apos;étude de votre candidature. Si vous ne les
        renseignez pas, nous ne pourrons pas traiter votre candidature. Les autres champs sont facultatifs.
      </p>
      <p>
        Votre pièce d&apos;identité, votre numéro de sécurité sociale (carte vitale) et vos coordonnées bancaires (RIB)
        sont demandés <strong>dès l&apos;inscription</strong> et sont obligatoires, pour deux raisons :
      </p>
      <ul>
        <li>
          ACCECIT met du personnel à disposition d&apos;entreprises clientes : une mission peut vous être proposée très
          rapidement, et la déclaration préalable à l&apos;embauche (DPAE) doit être faite avant votre prise de poste.
          Ces informations doivent donc être disponibles dès que vous êtes susceptible d&apos;être placé(e) ;
        </li>
        <li>
          votre parcours (tests, formation) mobilise nos équipes : nous devons vérifier votre identité et votre
          autorisation de travail avant de l&apos;engager, plutôt que de constater au moment de l&apos;embauche
          qu&apos;elle n&apos;est pas possible.
        </li>
      </ul>
      <p>
        Sans ces pièces, votre candidature ne peut pas être poursuivie. Votre pièce d&apos;identité et votre numéro de
        sécurité sociale ne sont jamais communiqués aux entreprises clientes.
      </p>
      <p>
        La case « conservation du profil » est facultative. La laisser décochée n&apos;a aucune conséquence sur
        l&apos;étude de votre candidature.
      </p>

      <SousTitre>5. Qui a accès à vos données</SousTitre>
      <ul>
        <li>
          les collaborateurs d&apos;ACCECIT habilités en charge du recrutement et de l&apos;administration du personnel,
          chacun pour ce qui le concerne ;
        </li>
        <li>
          lorsque c&apos;est nécessaire, les entreprises clientes intéressées par votre profil, limité aux informations
          utiles à l&apos;examen de votre candidature (jamais votre numéro de sécurité sociale ni votre pièce
          d&apos;identité) ;
        </li>
        <li>
          les organismes publics habilités (URSSAF, organismes de sécurité sociale, administration) lorsque la loi
          l&apos;impose ;
        </li>
        <li>
          nos prestataires techniques, agissant sur nos instructions et tenus à la confidentialité : hébergement de
          l&apos;application (Microsoft Azure, région France Central), base de données (Neon, région AWS Francfort,
          Allemagne), stockage des documents et messagerie (Microsoft 365), filtrage des emails (MailInBlack),
          envoi de SMS (AllMySMS).
        </li>
      </ul>
      <p>Vos données ne sont jamais vendues ni utilisées à des fins publicitaires.</p>

      <SousTitre>6. Transferts hors de l&apos;Union européenne</SousTitre>
      <p>
        Vos données sont hébergées dans l&apos;Union européenne.
      </p>

      <SousTitre>7. Combien de temps nous conservons vos données</SousTitre>
      <ul>
        <li>
          Candidature en cours d&apos;examen : vos données sont conservées tant que votre candidature est en cours.
          Elle est considérée comme non retenue lorsque votre test ou votre formation n&apos;a pas été validé, ou
          lorsqu&apos;elle reste sans suite pendant six mois (dossier incomplet, test non planifié ou non passé).
        </li>
        <li>
          Candidature non retenue, sans accord pour le vivier : conservée <strong>un mois</strong> à compter de notre
          dernier contact, puis supprimée.
        </li>
        <li>
          Candidature non retenue, avec accord pour le vivier : conservée <strong>six mois</strong> à compter de notre
          dernier contact, puis supprimée, sauf si vous retirez votre accord avant.
        </li>
        <li>
          Si vous êtes recruté(e) : vos données sont transférées dans votre dossier salarié et conservées{' '}
          <strong>dix ans</strong> à compter de la validation de votre dernière déclaration préalable à
          l&apos;embauche (DPAE).
        </li>
        <li>
          Pièce d&apos;identité, numéro de sécurité sociale et RIB : si vous n&apos;êtes pas recruté(e), supprimés avec
          votre candidature ; si vous êtes recruté(e), conservés dix ans à compter de la validation de votre dernière
          DPAE, puis supprimés.
        </li>
        <li>
          Candidature ayant fait l&apos;objet d&apos;un refus définitif : supprimée un mois après notre dernier
          contact, que vous ayez accepté ou non la conservation de votre profil.
        </li>
        <li>
          Rendez-vous inscrits dans l&apos;agenda de nos formateurs : supprimés un an après la date du rendez-vous.
        </li>
        <li>
          Preuve de vos choix (horodatage de la case vivier) : conservée deux ans à compter de ce choix pour pouvoir
          démontrer notre conformité.
        </li>
      </ul>

      <SousTitre>8. Vos droits</SousTitre>
      <p>Vous pouvez à tout moment demander :</p>
      <ul>
        <li>l&apos;accès à vos données et une copie de celles-ci ;</li>
        <li>leur rectification si elles sont inexactes ou incomplètes ;</li>
        <li>leur effacement, dans les limites prévues par la loi ;</li>
        <li>la limitation de leur traitement ;</li>
        <li>vous opposer au traitement fondé sur notre intérêt légitime ;</li>
        <li>
          la portabilité des données que vous nous avez fournies, lorsque le traitement repose sur votre consentement ou
          sur des mesures précontractuelles.
        </li>
      </ul>
      <p>
        Lorsque le traitement repose sur votre consentement (conservation dans le vivier), vous pouvez le{' '}
        <strong>retirer à tout moment</strong>, sans que cela remette en cause les traitements déjà réalisés.
      </p>
      <p>
        Pour exercer vos droits : paris@accecit.com ou par courrier à notre siège social (adresse au point 1). Nous
        pouvons vous demander un justificatif d&apos;identité en cas de doute raisonnable sur votre identité. Nous vous
        répondons dans un délai d&apos;un mois.
      </p>

      <SousTitre>9. Réclamation</SousTitre>
      <p>
        Si vous estimez que vos droits ne sont pas respectés, vous pouvez introduire une réclamation auprès de la CNIL :
        www.cnil.fr, 3 place de Fontenoy, TSA 80715, 75334 Paris Cedex 07.
      </p>

      <SousTitre>10. Décision automatisée</SousTitre>
      <p>
        Aucune décision vous concernant n&apos;est prise sur le seul fondement d&apos;un traitement automatisé, y
        compris un profilage. Votre candidature est toujours examinée par un collaborateur d&apos;ACCECIT.
      </p>
    </article>
  );
}
