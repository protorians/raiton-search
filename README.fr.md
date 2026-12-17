# @raiton/search — Recherche

[English](./README.md) | **Français**

> Full-text, hybride, vectoriel, facettes, synonymes et réindexation.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/search` fournit la recherche produit : full-text, hybride texte + vecteurs, facettes, synonymes, profils de classement et réindexation. Il alimente les interfaces et les kits métier, et partage ses index vectoriels avec `@raiton/knowledge` lorsque le RAG en a besoin.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `full-text` | Index inversé, analyse linguistique, pertinence et highlighting. | — |
| `hybrid` | Combinaison texte + vecteurs avec pondération et rerank. | full-text |
| `vector` | Recherche vectorielle via les embeddings de `@raiton/ai`. | hybrid |
| `facets` | Agrégations, filtres à facettes et comptages. | full-text |
| `synonyms` | Synonymes, stop words, dictionnaires et règles par index. | full-text |
| `reindex` | Réindexation complète ou incrémentale, zéro downtime et reprise. | full-text |

## Surfaces

- **REST** : routes générées depuis les contrats schema-first.
- **GraphQL** : surface optionnelle déléguée aux mêmes handlers et gardes.
- **MCP** : `search.query`, `search.index`, `search.reindex`, `search.status`.
- **CLI** : `raiton search init`, `raiton search index`, `raiton search query`, `raiton search reindex`, `raiton search doctor`.
- **Studio** : ressources d'administration générées depuis les contrats.

## Dépendances

- **`@raiton/ai`** : embeddings et rerank.
- **`@raiton/knowledge`** : index vectoriels et retrieval RAG.
- **`@raiton/auth`** : principal, tenant et ACL.
- **`@raiton/compliance`** : classification et masquage.
- **`@raiton/studio`** : inspection des index et réindexations.

## Standard « Raiton Bolt 2026 »

- [x] Capacités activables et configuration validée.
- [x] Contrat d'adaptateur + in-memory + génération ORM.
- [x] Contrats schema-first → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, événements, files, outbox et idempotence.
- [x] CLI, diagnostic, migrations et ressources Studio.
- [x] Hooks vault, compliance et IA.
- [x] Documentation FR/EN, tests et snapshots de contrats.

## Démarrer avec SpecKit

> Le scaffold `.specify/` et les skills `.agents/skills/` sont mutualisés depuis `raiton-auth`. Copier ces dossiers dans le module (ou exécuter SpecKit depuis le dépôt du module) avant de lancer les commandes.

```bash
# Depuis le dossier du module
$speckit-clarify specs/001-search-foundation/spec.md
$speckit-plan specs/001-search-foundation/spec.md
$speckit-tasks specs/001-search-foundation/spec.md
```
