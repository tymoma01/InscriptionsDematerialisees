// Texte français de la charte (règlement intérieur) : c'est la version signée, rattachée à la charte
// active en base. Fichier séparé parce qu'il est la seule exception au test sansDiffusion
// (« diffusion de tracts »).
export const SECTIONS_CHARTE = [
  {
    titre: 'Préambule.',
    texte:
      "Le présent règlement a pour objet de préciser les règles applicables au sein d'ACCECIT et chez ses entreprises clientes, dans l'intérêt de tous et pour la bonne marche du travail. Il s'applique à l'ensemble du personnel intérimaire et temporaire pendant la durée de sa mission.",
  },
  {
    titre: 'Article I : Ponctualité.',
    texte:
      "Le salarié doit se présenter à son poste de travail à l'heure fixée, en tenue de travail complète et conforme aux exigences du poste.",
  },
  {
    titre: 'Article II : Respect du règlement et de la clientèle.',
    texte:
      "Le salarié s'engage à respecter le règlement intérieur de l'entreprise cliente ainsi que sa clientèle. Ce règlement est disponible à l'accueil de l'agence et dans le cahier de correspondance de chaque site.",
  },
  {
    titre: 'Article III : Interdictions.',
    texte: 'Sont notamment interdits :',
    liste: [
      "la diffusion de tracts ou l'affichage non autorisé ;",
      'la circulation sans motif dans les zones réservées à la clientèle ;',
      "l'utilisation des chambres, salles de bains ou WC réservés à la clientèle ;",
      "toute vente ou tout achat avec les clients ou les employés de l'entreprise cliente ;",
      'les communications et visites personnelles, sauf urgence ;',
      "l'exécution de travaux personnels sur les lieux de travail ;",
      "l'emport non autorisé d'objets appartenant à l'entreprise cliente ;",
      "la dégradation d'affiches ;",
      'toute propagande politique, religieuse ou philosophique ;',
      'la réduction volontaire de la production.',
    ],
  },
  {
    titre: 'Article IV : Comportement et hygiène.',
    texte:
      "Le salarié doit adopter un comportement courtois envers la clientèle. Il est interdit de pénétrer sur le lieu de travail en état d'ébriété ou d'y introduire des boissons alcoolisées, ainsi que de fumer dans les zones où cela est signalé. Le salarié doit veiller à sa propreté vestimentaire et corporelle. Toute absence ou tout retard doit être signalé sans délai, et un justificatif doit être fourni dans un délai de 48 heures.",
  },
  {
    texte:
      "En cas d'urgence, un numéro est joignable au 01.56.56.69.56, du lundi au vendredi de 8h à 12h et de 14h à 18h, et le samedi et le dimanche de 8h à 15h. En dehors de ces horaires, un message peut être laissé.",
  },
];
