# Règles du dépôt — WarLike Monteur

## Ce dépôt

Un éditeur de montage vidéo dans le navigateur : séquence vidéo principale, pistes audio indépendantes, titres, effets, compositing par nœuds (pont avec WarLike Node) et export WebM réel. Site statique sans étape de build ; les médias importés ne quittent pas le navigateur. `extensions.html` installe les packs de mouvements et de fondus audio.

## Avant de proposer un changement

```sh
npm run test:unit
npm run test:export   # Chromium + ffmpeg : exporte réellement un WebM et le relit
```

## Interdit ici

- Envoyer un média, un projet ou une mesure d'usage vers un serveur : le montage est local (WL-LOCAL-001). La politique est `connect-src 'self' blob: data:`.
- Annoncer un format, un codec ou un effet d'export qui n'est pas réellement produit et vérifié par `tests/export.spec.mjs` (WL-HONEST-001).
- Modifier la source audio ou vidéo de l'utilisateur : fondus, volume et effets s'appliquent à la lecture et à l'export, jamais au fichier importé.
- Casser la relecture d'un projet ou d'un graphe de nœuds déjà enregistré, ou le format d'échange avec WarLike Node, sans migration (WL-DATA-001, WL-COMPAT-001).
- Accepter un pack d'extension sans le valider (`validateMotionPack`, `validateAudioFadePack`).
- Un script écrit dans une page, un `onclick="…"` ou une ressource d'un autre site : la politique est `script-src 'self'` (WL-WEB-004).
- Affaiblir un test pour le faire passer : un sélecteur se précise, une attente ne se supprime pas (WL-QUALITY-001).

## Autorisations

- Travail sur branche dédiée ; cinq pull requests ouvertes au plus (WL-PR-005).
- Ouvrir une PR, fusionner, modifier `main`, déployer ou toucher à Cloudflare : autorisation explicite du propriétaire (WL-PR-006).

## Règles communes

Ce dépôt suit la bible de production WarLike (dépôt `WarLike-Bible-`). Quand les capacités changent, le README et la version changent dans la même PR (WL-WORK-004).
