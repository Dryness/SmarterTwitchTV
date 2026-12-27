// The film's captions per language (film.json `lang`); `*word*` is set in the
// accent.
import settings from "./data/settings.json";

const COPY = {
  en: {
    cold: "Live streams, *built for the remote*",
    rail: "Every screen *one press away*",
    tabs: "Live, *categories*, VODs and clips",
    search: "Search that *keeps up*",
    theme: "Your theme, *your TV*",
    end: "Unofficial Twitch client for Android TV & Google TV",
  },
  fr: {
    cold: "Les lives, *à la télécommande*",
    rail: "Chaque écran *à une touche*",
    tabs: "Lives, *catégories*, VOD et clips",
    search: "La recherche *qui suit*",
    theme: "Votre thème, *votre télé*",
    end: "Client Twitch non officiel pour Android TV & Google TV",
  },
} as const;

export const T = COPY[settings.lang as keyof typeof COPY];
