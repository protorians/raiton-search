import {RaitonCommand} from "raiton/core"
import type {Command} from "commander"
import {SearchCliService, type CliResult} from "../cli/service.ts"

function emit(result: CliResult, options: Record<string, any> = {}): void {
  if (result.data !== undefined) {
    if (options.json || options.ci) {
      const payload = Array.isArray(result.data)
        ? {code: result.code, data: result.data}
        : {code: result.code, ...((result.data && typeof result.data === "object") ? result.data as object : {result: result.data})}
      process.stdout.write(`${JSON.stringify(payload)}\n`)
    } else if (result.message) {
      process.stdout.write(`${result.message}\n`)
    } else if (typeof result.data === "string") {
      process.stdout.write(`${result.data}\n`)
    } else {
      process.stdout.write(`${JSON.stringify(result.data, null, 2)}\n`)
    }
  } else if (result.message) {
    if (options.json || options.ci) process.stdout.write(`${JSON.stringify({code: result.code, message: result.message})}\n`)
    else process.stdout.write(`${result.message}\n`)
  }
  process.exitCode = result.code
}

export abstract class SearchDomainCommand extends RaitonCommand {
  protected readonly service: SearchCliService

  constructor(cli: Command, workdir: string, appdir = "") {
    super(cli, workdir, appdir)
    this.service = new SearchCliService(workdir)
  }

  protected get searchParent(): Command {
    const existing = this.cli.commands.find(command => command.name() === "search")
    if (existing) return existing
    return this.cli
      .command("search")
      .description("Recherche produit : full-text, hybride, vecteurs, facettes, synonymes et réindexation (@raiton/search)")
  }

  protected define(parent: Command, name: string, description: string, configure: (command: Command) => void): Command {
    const existing = parent.commands.find(command => command.name() === name)
    if (existing) {
      if ((existing as any).__raitonSearchCommand) return existing
      const index = parent.commands.indexOf(existing)
      if (index >= 0) (parent.commands as Command[]).splice(index, 1)
    }
    const command = parent.command(name).description(description)
    ;(command as any).__raitonSearchCommand = true
    configure(command)
    return command
  }

  protected options(command: any): Record<string, any> {
    if (command && typeof command.opts === "function") return command.opts()
    return command && typeof command === "object" ? command : {}
  }

  protected async done(result: CliResult | Promise<CliResult>, options: Record<string, any> = {}): Promise<void> {
    emit(await result, options)
  }
}

export class SearchCommand extends SearchDomainCommand {
  readonly name = "search"
  readonly description = "Recherche produit (@raiton/search)"
  readonly version = "0.1.0-beta.1"

  register(): void {
    const search = this.searchParent

    this.define(search, "init", "Initialise @raiton/search dans une application Raiton", command => {
      command
        .option("--capabilities <liste>", "Capacités séparées par des virgules")
        .option("--adapter <nom>", "Adaptateur (memory)")
        .option("--multi-tenant", "Active le mode multi-tenant")
        .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
        .option("--dialect <dialect>", "postgres, mysql, sqlite")
        .option("--directory <dir>", "Répertoire de persistance")
        .option("--default-index <nom>", "Index par défaut")
        .option("--dry-run", "Aucune écriture")
        .option("--yes", "Mode non interactif")
        .option("--force", "Remplace la configuration existante")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.init(this.options(cmd)), this.options(cmd)))
    })

    this.define(search, "index", "Indexe un document ou un lot de documents", command => {
      command
        .option("--index <nom>", "Nom de l'index")
        .option("--document <json|fichier>", "Document JSON ou fichier")
        .option("--file <fichier>", "Fichier JSON de document ou de lot")
        .option("--documents <json|fichier>", "Lot de documents JSON ou fichier")
        .option("--batch", "Indexation par lot")
        .option("--document-id <id>", "Identifiant du document")
        .option("--fields <json>", "Champs du document")
        .option("--schema <json|fichier>", "Schéma de champs pour créer l'index si absent")
        .option("--delete", "Supprime un document (requiert --force)")
        .option("--owner-id <id>", "Propriétaire du document")
        .option("--organization-id <id>", "Organisation")
        .option("--acl <liste>", "Principaux autorisés séparés par des virgules")
        .option("--tenant <id>", "Tenant")
        .option("--actor-id <id>", "Acteur")
        .option("--roles <liste>", "Rôles séparés par des virgules")
        .option("--force", "Confirme une opération destructive")
        .option("--dry-run", "Aucune écriture")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.index(this.options(cmd)), this.options(cmd)))
    })

    this.define(search, "query", "Interroge un index en mode lisible ou JSON", command => {
      command
        .option("--index <nom>", "Nom de l'index")
        .option("-q, --query <texte>", "Requête textuelle")
        .option("--mode <mode>", "full-text, hybrid, vector")
        .option("--filters <json>", "Filtres JSON")
        .option("--facets <liste>", "Champs de facettes séparés par des virgules")
        .option("--facet-ranges <json>", "Plages de facettes JSON")
        .option("--limit <nombre>", "Taille de page")
        .option("--offset <nombre>", "Décalage")
        .option("--browse", "Autorise une requête vide")
        .option("--ranking-profile <nom>", "Profil de classement")
        .option("--locale <locale>", "Locale pour les synonymes")
        .option("--vector <json>", "Vecteur de requête JSON")
        .option("--no-highlight", "Désactive le surlignage")
        .option("--tenant <id>", "Tenant")
        .option("--actor-id <id>", "Acteur")
        .option("--organization-id <id>", "Organisation")
        .option("--roles <liste>", "Rôles séparés par des virgules")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.query(this.options(cmd)), this.options(cmd)))
    })

    this.define(search, "reindex", "Réindexe un index avec reprise et bascule atomique", command => {
      command
        .option("--index <nom>", "Nom de l'index")
        .option("--mode <mode>", "full ou incremental", "full")
        .option("--since <iso>", "Date de départ pour l'incrémental")
        .option("--schema <json|fichier>", "Nouveau schéma cible")
        .option("--target-fields <json|fichier>", "Nouveaux champs cibles")
        .option("--batch-size <nombre>", "Taille de lot")
        .option("--job <id>", "Tâche de réindexation à reprendre")
        .option("--max-batches <nombre>", "Nombre maximum de lots traités")
        .option("--no-switch", "Ne bascule pas automatiquement après complétion")
        .option("--tenant <id>", "Tenant")
        .option("--actor-id <id>", "Acteur")
        .option("--organization-id <id>", "Organisation")
        .option("--dry-run", "Aucune écriture")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.reindex(this.options(cmd)), this.options(cmd)))
    })

    this.define(search, "doctor", "Diagnostique les index, analyseurs et réindexations", command => {
      command
        .option("--json", "Sortie JSON")
        .option("--ci", "Sortie CI")
        .action((cmd: Command) => this.done(this.service.doctor(this.options(cmd)), this.options(cmd)))
    })

    this.define(search, "capabilities", "Liste les capacités et leur disponibilité", command => {
      command
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.capabilities(this.options(cmd)), this.options(cmd)))
    })

    this.define(search, "generate", "Génère le schéma SQL, les modèles et le squelette d'adaptateur", command => {
      command
        .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
        .option("--dialect <dialect>", "postgres, mysql, sqlite")
        .option("--directory <dir>", "Répertoire de sortie")
        .option("--prefix <prefix>", "Préfixe des tables")
        .option("--dry-run", "Aucune écriture")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.generate(this.options(cmd)), this.options(cmd)))
    })

    search.action((cmd: Command) => this.done(this.service.doctor(this.options(cmd)), this.options(cmd)))
  }
}

export default SearchCommand
