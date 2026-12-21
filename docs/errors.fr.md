[English](./errors.md) | **Français**

# Catalogue d'erreurs — @raiton/search

Chaque erreur possède un code stable, un statut HTTP, un message français par
défaut et une ancre de documentation. Les codes ne révèlent jamais l'existence
d'un enregistrement ou d'un tenant.

| Code | Statut | Signification | Remédiation |
|---|---|---|---|
| `SEARCH_CONFIG_INVALID` | 500 | La configuration est invalide. | Corrigez les champs signalés ; exécutez `raiton search doctor`. |
| `SEARCH_CONTRACT_INCOMPATIBLE` | 500 | La version de configuration ou de contrat est incompatible. | Utilisez la version supportée (`configVersion: 1`). |
| `SEARCH_CAPABILITY_UNKNOWN` | 500 | Capacité inconnue. | Utilisez un identifiant, un code à 3 chiffres ou un alias de `CAPABILITIES`. |
| `SEARCH_CAPABILITY_DEPENDENCY` | 500 | Une dépendance de capacité manque. | Activez la capacité requise (ex. `full-text` avant `facets`). |
| `SEARCH_CAPABILITY_DISABLED` | 403 | La capacité est désactivée. | Activez-la dans la configuration. |
| `SEARCH_SECRET_MISSING` | 500 | Une variable de secret requise est absente. | Définissez `SEARCH_SIGNING_KEY` / `SEARCH_ENCRYPTION_KEY` ou désactivez l'exigence. |
| `SEARCH_ADAPTER_MISSING` | 500 | Aucun adaptateur de recherche configuré. | Fournissez `MemorySearchAdapter` ou un adaptateur généré. |
| `SEARCH_ADAPTER_INCOMPLETE` | 500 | L'adaptateur manque d'opérations ou de capacités. | Implémentez les opérations/capacités nommées. |
| `SEARCH_TENANT_REQUIRED` | 403 | Opération multi-tenant sans tenant. | Résolvez le tenant côté serveur. |
| `SEARCH_TENANT_FORBIDDEN` | 403 | Accès inter-tenant refusé. | Utilisez uniquement le contexte du tenant effectif. |
| `SEARCH_PERMISSION_DENIED` | 403 | Permission refusée (y compris surfaces non authentifiées). | Authentifiez-vous et accordez le scope requis. |
| `SEARCH_INDEX_NOT_FOUND` | 404 | Index inconnu pour ce tenant. | Créez l'index ou vérifiez son nom/tenant. |
| `SEARCH_INDEX_EXISTS` | 409 | Un index actif porte déjà ce nom. | Mettez-le à jour ou choisissez un autre nom. |
| `SEARCH_INDEX_INVALID` | 422 | Schéma, nom, analyseur ou champ d'index invalide. | Corrigez les champs/analyseur signalés. |
| `SEARCH_DOCUMENT_NOT_FOUND` | 404 | Document inconnu ou inaccessible. | Vérifiez l'identifiant, le tenant et l'ACL. |
| `SEARCH_DOCUMENT_INVALID` | 422 | Le document ne respecte pas le schéma de l'index. | Corrigez les champs manquants/typés ; voir `issues`. |
| `SEARCH_QUERY_INVALID` | 422 | Requête, mode, filtres, facettes ou pagination invalides. | Corrigez le paramètre signalé. |
| `SEARCH_QUERY_EMPTY` | 422 | La requête est vide. | Fournissez `q` ou activez `browse: true`. |
| `SEARCH_QUERY_TOO_LONG` | 422 | La requête dépasse `maxQueryLength`. | Raccourcissez la requête ou augmentez la limite. |
| `SEARCH_SYNONYM_INVALID` | 422 | Ensemble de synonymes mal formé, vide, dupliqué ou cyclique. | Utilisez des groupes d'au moins deux termes uniques. |
| `SEARCH_SYNONYM_NOT_FOUND` | 404 | Ensemble de synonymes inconnu pour ce tenant. | Vérifiez l'identifiant de l'ensemble. |
| `SEARCH_RANKING_PROFILE_INVALID` | 422 | Profil de classement invalide. | Corrigez les poids, boosts ou noms de champs. |
| `SEARCH_RANKING_PROFILE_NOT_FOUND` | 404 | Profil de classement inconnu pour ce tenant. | Créez-le ou vérifiez son nom/identifiant. |
| `SEARCH_REINDEX_NOT_FOUND` | 404 | Tâche de réindexation inconnue pour ce tenant. | Vérifiez l'identifiant de la tâche. |
| `SEARCH_REINDEX_CONFLICT` | 409 | Une réindexation est déjà active pour cet index. | Reprenez ou terminez la tâche existante. |
| `SEARCH_REINDEX_FAILED` | 409 | La réindexation a échoué ; l'ancien index reste actif. | Inspectez l'erreur et reprenez depuis le curseur. |
| `SEARCH_REINDEX_NOT_READY` | 409 | La tâche de réindexation n'est pas terminée. | Traitez les lots restants avant la bascule. |
| `SEARCH_EMBEDDINGS_MISSING` | 422 | Vecteurs, dimensions ou fournisseur absents. | Indexez des vecteurs, configurez `embeddingProvider` ou activez `embeddings.fallbackHash`. |
| `SEARCH_QUOTA_EXCEEDED` | 429 | Quota d'index, de documents, de page ou de facettes dépassé. | Réduisez la requête ou augmentez le quota en configuration. |
| `SEARCH_VALIDATION_FAILED` | 422 | Charge utile de requête invalide. | Corrigez le champ signalé. |
| `SEARCH_IDEMPOTENCY_CONFLICT` | 409 | L'opération entre en conflit avec l'état existant. | Utilisez `--force` ou mettez à jour la ressource existante. |
| `SEARCH_NOT_IMPLEMENTED` | 501 | Opération non implémentée. | Vérifiez la version du module et les capacités. |
