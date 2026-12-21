# @raiton/search — Recherche

[English](./README.md) | **Français**

> Recherche plein texte, hybride et vectorielle, facettes, synonymes et réindexation sans downtime.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/search` fournit la recherche produit pour le framework Raiton : un
contrat d'index typé et ORM-agnostique, une recherche plein texte en mémoire
déterministe avec pertinence, highlighting et pagination, une recherche hybride
texte + vecteurs pilotée par des fournisseurs d'embeddings injectés, des
agrégations à facettes, des synonymes et stop words par index, des profils de
classement et une réindexation sans downtime avec reprise par curseur.

Il alimente les interfaces et les kits métier et partage son contrat de champ
vectoriel avec `@raiton/knowledge` lorsque le RAG a besoin d'embeddings. Ce
n'est ni un moteur RAG, ni une base de données, ni un moteur d'analytics.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `foundation` | Noyau, configuration validée, contrat d'adaptateur, plugin, diagnostic et CLI. | — |
| `full-text` | Index inversé, analyseurs, pertinence, highlighting, pagination et filtres. | `foundation` |
| `hybrid` | Combinaison pondérée texte + vecteurs avec rerank optionnel et traçabilité. | `full-text` |
| `vector` | Recherche par similarité cosinus sur embeddings injectés ou hachés déterministes. | `hybrid` |
| `facets` | Agrégations par terme et par plage numérique sur le résultat filtré. | `full-text` |
| `synonyms` | Ensembles de synonymes par index et locale, expansion à la requête. | `full-text` |
| `reindex` | Réindexation complète ou incrémentale, reprise par curseur, bascule atomique. | `full-text` |

`foundation` est toujours inclus. Les capacités acceptent les noms canoniques,
les codes à 3 chiffres (`001`–`007`) et les alias ; une dépendance manquante est
refusée fail-closed avec `SEARCH_CAPABILITY_DEPENDENCY`.

## Démarrage rapide

```ts
import {
  createSearchKernel,
  MemorySearchAdapter,
} from "@raiton/search"

const kernel = createSearchKernel({
  capabilities: ["foundation", "full-text", "facets", "synonyms", "reindex"],
  maxPageSize: 50,
}, {
  adapter: new MemorySearchAdapter(),
  validateSecrets: false, // définir SEARCH_SIGNING_KEY / SEARCH_ENCRYPTION_KEY si requis
})

await kernel.indexes.create({
  name: "products",
  fields: [
    { name: "title", type: "text", searchable: true, weight: 2 },
    { name: "category", type: "keyword", filterable: true, facetable: true },
    { name: "price", type: "number", filterable: true, facetable: true },
  ],
})

await kernel.documents.index("products", {
  documentId: "p1",
  fields: { title: "Wireless Bluetooth Headphones", category: "audio", price: 199 },
  acl: ["*"], // par défaut à l'intérieur du tenant
})

const result = await kernel.search.query({
  index: "products",
  q: "wireless headphones",
  filters: [{ field: "category", op: "eq", value: "audio" }],
  facets: ["category", "price"],
})
console.log(result.hits[0].highlights.title) // ["<mark>Wireless</mark> ..."]
```

Dans une application Raiton, montez le Bolt via l'Artifact Bridge
(`package.json#raiton.artifacts` pointe vers `source/artifacts.ts`) ; n'enregistrez
pas les routes, jobs ou outils MCP manuellement. Configurez-le sous
`raiton.config.*` (section `search`) ou `raiton-search.config.json`.

## Surfaces

- **REST** : routes `/search/*` générées depuis les contrats schema-first,
  protégées par `@Authenticate("jwt")` et les scopes (`search:read`,
  `search:index`, `search:query`, `search:reindex`, `search:synonyms`,
  `search:ranking`).
- **GraphQL** : résolveur `SearchQuery` optionnel et mutations déléguant aux
  mêmes services du noyau.
- **CQRS** : un contrat et un handler par action.
- **MCP** : `search.query` (`search:query`), `search.index` (`search:index`),
  `search.reindex` (`search:reindex`), `search.status` (`search:read`).
- **CLI** : `raiton search init|index|query|reindex|doctor|capabilities|generate`.
- **Studio** : ressources générées depuis les contrats CQRS.

## Comportement de la recherche

- **Analyseur** : minuscules, découpage sur la ponctuation, stop words
  français/anglais configurables et stemming simple. Les analyseurs sont
  déclarés globalement et par index.
- **Score** : fréquence de terme × poids de champ × poids du profil de
  classement, bonus de phrase exacte et règles de boost additives. Les égalités
  sont triées par `updatedAt` puis `documentId`.
- **Filtres** : `eq`, `in`, `range`, `boolean` sur les champs déclarés
  `filterable` ; les filtres de métadonnées `ownerId` et `organizationId` sont
  aussi supportés.
- **Facettes** : calculées sur les documents accessibles correspondant à la
  requête et à **tous les filtres actifs** (y compris les filtres de facettes
  combinés), avant pagination. Les comptages par terme sont triés par comptage
  puis valeur. Les plages numériques utilisent `[from, to)`.
- **Highlighting** : les jetons correspondants sont entourés de `<mark>` dans
  les champs recherchables non masqués. Les champs masqués n'apparaissent jamais
  dans les résultats, le highlighting ou les facettes.
- **Hybride/vectoriel** : similarité cosinus sur un `embeddingProvider` injecté
  ou des embeddings hachés déterministes. Score hybride = texte normalisé ×
  textWeight + cosinus borné × vectorWeight. Les pondérations viennent du profil
  de classement ou de la configuration. Un hook `rerank` optionnel peut
  réordonner les résultats et est tracé.
- **Synonymes** : groupes d'au moins deux termes ; les doublons et les termes
  partagés entre groupes (boucles) sont rejetés. L'expansion ajoute les radicaux
  synonymes à `synonyms.expansionWeight` ; le filtre de locale s'applique
  lorsqu'il est fourni.
- **Réindexation** : construit une nouvelle version inactive par lots, persiste
  le curseur après chaque lot transactionnel, laisse l'ancienne version servir
  et bascule atomiquement uniquement à la fin. Le mode incrémental recopie les
  documents inchangés et traite le delta après `since` (par défaut
  `lastReindexedAt` de la version active). Les anciennes versions sont archivées
  par défaut ou supprimées si `reindex.keepOldVersions` vaut false.

## Sécurité et multi-tenant

- En mode `multiTenant`, chaque opération exige un tenant résolu côté serveur ;
  le tenant n'est jamais pris depuis un filtre client.
- Les lectures/écritures inter-tenant renvoient le même refus introuvable qu'une
  ressource absente. Les entrées d'audit sont cloisonnées par tenant.
- Les documents sont filtrés fail-closed avant le score ou les facettes :
  1. égalité de tenant ;
  2. ACL `"*"` ou principal/rôle de l'acteur présent dans `acl` ;
  3. un document rattaché à une organisation exige l'organisation de l'acteur
     ou sa propriété.
- `acl` vaut `["*"]` uniquement lorsque ni `acl` ni `principals` ne sont fournis
  ; passez des ACL explicites pour les documents restreints.
- Hooks optionnels : `vault.encrypt`, `vault.sign`, `vault.blindIndex`
  (filtrage des champs masqués via index aveugles), `compliance.evidence`,
  `compliance.erase`, `agents.resources`, `embeddingProvider`, `rerank` et
  `beforeReindexBatch`.
- Les secrets `SEARCH_SIGNING_KEY` et `SEARCH_ENCRYPTION_KEY` sont optionnels
  sauf si `secrets.requireSigningKey` / `secrets.requireEncryptionKey` est
  activé ; le démarrage et le diagnostic échouent alors fail-closed.

## Configuration

`raiton-search.config.json` (version 1) est validé au démarrage :

- `capabilities`, `multiTenant`, `defaultIndex` (`"default"`).
- `analyzers`, `defaultAnalyzer` (`"standard"`), `tokenizer`, `stopWords`,
  `stemming`.
- `maxPageSize` (100), `defaultPageSize` (10), `maxQueryLength` (512).
- `hybrid` (`0.7` / `0.3`), `embeddings` (`dimensions: 16`, `fallbackHash:
  true`), `facets.maxFacets` / `maxValues`, `ranking.phraseBoost`,
  `synonyms.expansionWeight`.
- `reindex` (`batchSize: 50`, `keepOldVersions: true`, `staleAfterSeconds`).
- `quotas` (`maxIndexes`, `maxDocumentsPerIndex`, `maxReindexJobs`).
- `persistence` (`orm`, `dialect`, `directory`, `tablePrefix`, `manifest`),
  `secrets`, `observability`, `audit`.

## Migrations et persistance

La persistance est ORM-agnostique : le cœur n'importe jamais d'ORM.
`SearchAdapter` expose six dépôts (`indices`, `documents`, `synonyms`,
`rankingProfiles`, `reindexJobs`, `audit`) et une `transaction` sérialisée.
`raiton search generate` produit du SQL multi-dialecte (`schema.sql`), les tables
TypeScript, les modèles et un squelette d'adaptateur, ainsi que
`raiton-search.persistence.json`. Le diagnostic signale les migrations en
attente sans les appliquer automatiquement.

## CLI

```bash
bun run source/bin/index.ts search init --capabilities full-text,facets
bun run source/bin/index.ts search index --index products --schema schema.json --document doc.json --json
bun run source/bin/index.ts search query --index products --query "wireless" --facets category --json
bun run source/bin/index.ts search reindex --index products --mode full --json
bun run source/bin/index.ts search doctor --json
bun run source/bin/index.ts search capabilities --json
bun run source/bin/index.ts search generate --orm drizzle --dialect postgres
```

Les codes de sortie sont stables : `0` succès, `1` usage/validation/refus (y
compris l'absence de `--force` pour la suppression destructive `index --delete`),
`2` échec de configuration/prérequis/diagnostic.

## Jobs

`planSearchJobs(config)` retourne les descripteurs filtrés par capacités
actives : traitement/reprise de réindexation (file `search-reindex`), rafraîchissement
des synonymes et optimisation/nettoyage d'index (file `search-maintenance`),
chacun avec clé de déduplication, politique de retry et DLQ.

## Tests

```bash
bun install
bun run typecheck
bun test tests
```

Tous les tests sont déterministes : injectez une horloge `now`, utilisez
`MemorySearchAdapter`, les embeddings hachés déterministes ou un faux
fournisseur, et n'effectuez aucun appel réseau.

## Erreurs

Chaque erreur publique expose un code stable `SEARCH_*`, un statut HTTP, un
message français par défaut et un lien de documentation. Voir
[docs/errors.fr.md](./docs/errors.fr.md) (français) et
[docs/errors.md](./docs/errors.md) (anglais).

## Licence

MIT
