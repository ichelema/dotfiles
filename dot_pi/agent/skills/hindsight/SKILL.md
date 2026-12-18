---
name: hindsight
description: >-
  Memoria persistente Hindsight (retain, recall, reflect), condivisa con Claude Code. Usala quando
  l'utente chiede di consultare la memoria su lavoro, decisioni o configurazioni passate, o di
  salvare qualcosa in memoria; prima di un retain o di un reflect; quando lavori su bank, tag o tool
  di memoria; quando il server Hindsight non risponde.
---

# Hindsight Memory System

Indice: Sicurezza · Bank · Tool MCP · Retain · Il campo `context` · Regole di Tagging · Recall ·
Reflect · Mental model e knowledge page · Se Hindsight non risponde · Per approfondire

Hindsight è la memoria a lungo termine condivisa con Claude Code: stesso server, stessi bank. In pi
i tool arrivano dal server MCP `hindsight` definito in `~/.pi/agent/mcp.json` e si chiamano
`mcp__hindsight__<tool>`. Recall e retain li chiami tu: l'unico automatismo è il blocco dei mental
model a inizio sessione.

Ogni risultato di `recall` ha solo `id`, `fact_type`, `date` e `text`: i metadati completi di un
fatto si leggono con `get_memory`. Non usare `uvx hindsight-embed` o `hindsight-embed memory`: se
non trova un server su `localhost:8888`, `hindsight-embed` avvia lì un daemon locale con un database
proprio e occupa la porta del tunnel verso la VPS.

## Sicurezza

La memoria non è la source of truth. Repository, file, test, lockfile, configurazioni e
documentazione corrente hanno sempre priorità rispetto alla memoria persistente.

## Bank

Il bank lo sceglie lo shim di Trinity (`hooks/hindsight/mcp/hindsight-mcp-shim.sh`) all'avvio della
sessione, dalla cartella in cui è partito pi:

| Dove parte pi                      | Bank                                                           |
| ---------------------------------- | -------------------------------------------------------------- |
| repository git con remote `origin` | nome del repository nel remote (`…/dotfiles.git` → `dotfiles`) |
| repository git senza remote        | nome della cartella radice del repository                      |
| repository Trinity, o fuori da git | bank core `trinity-project`                                    |

- `mcp__hindsight__get_bank` dice su quale bank stai lavorando.
- Il bank resta lo stesso per tutta la sessione, anche se cambi cartella. Per lavorare sul bank di
  un altro progetto si apre pi nella sua cartella.
- Un bank nuovo nasce al primo retain.

I tool MCP vedono un solo bank. Le informazioni trasversali (preferenze dell'utente, macchine,
convenzioni comuni) stanno nel core `trinity-project`: da un altro progetto, se servono, interroga
il core con l'API HTTP:

```bash
curl -s -m 60 -X POST http://127.0.0.1:8888/v1/default/banks/trinity-project/memories/recall \
  -H 'Content-Type: application/json' \
  -d '{"query":"<domanda>","budget":"mid","max_tokens":2048}' |
  jq -r '.results[] | "\(.type) | \((.mentioned_at // "")[0:10]) | \(.text)"'
```

Con l'API HTTP solo letture (`recall`, richieste `GET`): le scritture passano dai tool MCP, che
rispettano l'allowlist.

## Tool MCP

`recall`, `retain` e `reflect` sono dichiarati al modello. Gli altri tool del server si caricano con
`tool_search` o si chiamano da uno script `codemode`.

| Tool                      | Quando usarlo                                                            | Modo      |
| ------------------------- | ------------------------------------------------------------------------ | --------- |
| `mcp__hindsight__retain`  | Memorizzare informazioni nuove (preferenze, decisioni, lezioni)          | asincrono |
| `mcp__hindsight__recall`  | Recuperare memorie semanticamente rilevanti per una query                | sincrono  |
| `mcp__hindsight__reflect` | Sintesi disposition-aware su una domanda usando le memorie come contesto | sincrono  |

Tool ausiliari:

- `list_memories` — elenca tutte le memorie del bank (debug)
- `get_memory` — recupera una memoria per id, con i metadati completi
- `sync_retain` — retain sincrono
- `get_operation` / `list_operations` / `cancel_operation` — stato e gestione delle operazioni async
- `list_documents` / `get_document` — gruppi di memorie (un retain = un document)
- `update_memory` / `invalidate_memory` — corregge/ritira fatti `world` o `experience`; le
  `observation` sono derivate dalle fonti
- `get_bank` / `list_tags` — ispezione del bank e dei tag
- `search_pages` / `get_page` — cerca e legge le knowledge page del bank
- `delete_document` — cancella un documento e le memorie associate; chiedere conferma all'utente
  prima

`update_bank`, `clear_memories` e `delete_bank` non sono nell'allowlist del server.

## Retain

Alla fine di un task significativo salva le informazioni durevoli con `mcp__hindsight__retain`.
Passa **contesto ricco e crudo**, non frasi pre-digerite: l'LLM estrae meglio i fatti dal testo
originale. Il retain è asincrono: ritorna un `operation_id`, e i fatti diventano cercabili quando
l'estrazione finisce (`get_operation`).

```json
{
  "content": "L'agente pi ha risolto l'errore di idratazione di React spostando l'accesso a localStorage all'interno di useEffect",
  "context": "L'agente pi riferisce il proprio lavoro: debugging dell'idratazione React lato client nel progetto frontend",
  "tags": ["claude-code", "repo:<nome-repo>"]
}
```

Salva:

- decisioni architetturali e modifiche alle convenzioni
- risultati di debugging non ovvi, workaround, incompatibilità e requisiti di versione
- vincoli specifici del progetto
- preferenze dell'utente
- lavoro irrisolto e follow-up futuri

Non salvare:

- API key, password, token e altri segreti
- dati personali sensibili senza richiesta esplicita
- log rumorosi e stack trace completi, salvo la root cause
- cose già nel codice o nella git history
- stato effimero della sessione corrente
- documentazione già caricata (es. `AGENTS.md`)

## Il campo `context`: descrittivo, non strutturale

Il `context` del retain entra solo nel prompt dell'LLM estrattore come cornice interpretativa: non
partecipa al recall filtering, alle relazioni (= entità) né allo scope di consolidation (= tag).

Conseguenza: una categoria secca ("tooling", "preferences") è il valore meno utile possibile — non
descrive nulla. Usa una **descrizione del dominio del task**:

| ❌ Categoria secca | ✅ Dominio descrittivo                                                              |
| ------------------ | ----------------------------------------------------------------------------------- |
| `tooling`          | `git/github del progetto Trinity: hosting, autenticazione SSH, convenzioni di push` |
| `learnings`        | `compilazione gemme native Ruby su Windows UCRT64 con GCC 16`                       |
| `preferences`      | `preferenze di scripting dell'utente: linguaggi e shell su MSYS2`                   |

Regola pratica: il context deve rispondere a "_in quale dominio l'estrattore deve interpretare
questo testo?_" — max 1 riga, specifica, coi nomi propri.

**Chi parla.** Il context, insieme alla forma del content, decide anche il tipo di fatto:
`experience` (azioni dell'assistente) o `world`. Hindsight 1.0 non indica all'estrattore chi è il
narratore: in un `retain` scritto in prosa senza chi parla escono solo fatti `world`. Apri il
context con `L'agente pi riferisce il proprio lavoro:`, per esempio
`L'agente pi riferisce il proprio lavoro: compilazione gemme native Ruby su Windows UCRT64 con GCC 16`,
e nel content scrivi le azioni in forma attiva con soggetto `L'agente pi` («L'agente pi ha corretto
X», non «è stato corretto X» né «pi ha corretto X»). Prova del 2026-12-18 con
`memories/dry-run-extract` (stesso testo, 2 run per variante): col soggetto `pi` in un run su due
tutte le azioni sono uscite `world`; con `L'agente pi` sono uscite `experience` in entrambi.
Conoscenza e preferenze dell'utente restano `world`.

## Regole di Tagging

I tag hanno due lavori: filtro di recall e recinto di consolidation — le observation si fondono solo
tra memorie con lo stesso identico set di tag. Un tag in più non arricchisce: **frammenta**.

Usa solo i tag universali, identici a quelli di Claude Code:

- `claude-code` — sempre, anche da pi: è l'ancora di recall del bank, non il nome dell'autore. Un
  tag `pi` separerebbe le memorie di pi da quelle di Claude Code
- `repo:<nome>` — scoping di progetto (nome dal remote origin, stabile)
- `branch:<nome>` — solo se il fatto è davvero specifico del branch

Non aggiungere tag semantici (`project`, `preferences`, `learning`, linguaggi, sottosistemi…): la
selettività del recall la fa la query semantica; il dominio lo porta il `context`; le connessioni le
fanno le entità estratte. Per un fatto intenzionalmente globale (valido su tutti i progetti), usa
solo `claude-code`.

## Recall

Usa `mcp__hindsight__recall` all'inizio di un nuovo task, dopo un reset del contesto o quando
l'utente fa riferimento a lavoro precedente: convenzioni, decisioni passate, bug ricorrenti,
preferenze, TODO irrisolti, vincoli.

Per un recall singolo durante il lavoro usa `budget: "high"`. La ricerca approfondita su richiesta
dell'utente segue `consultare-memoria.md` (vedi «Per approfondire»).

```json
{
  "query": "problemi precedenti, soluzioni alternative e procedure per questo repository",
  "budget": "high",
  "tags": ["claude-code", "repo:<nome-repo>"],
  "tags_match": "any"
}
```

Considera la memoria richiamata come contesto consultivo: controlla i fatti mutabili direttamente
nel repository.

## Reflect

Usa `mcp__hindsight__reflect` quando serve una sintesi o un giudizio, non solo il recupero: tradeoff
architetturali, pattern ricorrenti, "basandoti sul lavoro precedente", "cosa dovremmo fare adesso",
"perché continuiamo ad avere questo problema". Costa più di `recall`.

```json
{
  "query": "Quale approccio di implementazione corrisponde meglio alle preferenze passate dell'utente e ai vincoli di questo progetto?",
  "context": "Usa i ricordi relativi a preferenze, decisioni precedenti, fallimenti, strumenti e architettura.",
  "budget": "mid",
  "max_tokens": 2000,
  "tags": ["claude-code"],
  "tags_match": "any"
}
```

## Mental model e knowledge page

All'avvio di una sessione nuova l'estensione `hindsight-mental-models.ts` mette nel contesto il
blocco «Hindsight knowledge pages»: i mental model del bank del progetto, cioè sintesi che il server
rigenera dalle memorie. È lo stesso blocco che Claude Code riceve dal suo hook di avvio:
l'estensione esegue lo stesso script di Trinity (`hooks/hindsight/hindsight-mm-inject.sh`).

- Quali pagine: quelle elencate in `mental_models` (o `mental_models_inject_ids`) dentro
  `hindsight.config.json` nella radice del progetto. Senza quel file valgono gli id di Trinity
  (`user-profile`, `project-conventions`), di norma presenti solo nel bank core `trinity-project`.
- Il blocco entra una sola volta per sessione, al primo prompt, e resta nel transcript. I subagenti
  non lo ricevono.
- È contesto consultivo: i fatti che cambiano si controllano nel repository.
- Le knowledge page del bank (per esempio Feature Work, Decisions, Conventions, Components,
  Concepts) non sono nel blocco: cercale con `search_pages` e leggile con `get_page`.
- Se il blocco manca: il server non rispondeva all'avvio, oppure il bank del progetto non ha ancora
  i mental model. Come crearli è in `setup.md` (vedi «Per approfondire»).

## Se Hindsight non risponde

Controllo rapido (`200` = server raggiungibile):

```bash
curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8888/health
```

- Il server gira solo sulla VPS `infomaniak`, come servizio utente: lì si controlla con
  `systemctl --user status hindsight`.
- Sui PC il server si raggiunge con un tunnel SSH su `127.0.0.1:8888`. Lo apre l'hook di avvio di
  Claude Code: pi non lo apre. A mano:
  `HINDSIGHT_SSH_TUNNEL=hindsight-vps bash ~/.claude/skills/trinity/hooks/hindsight/hindsight-ensure-up.sh`.
- Quando il server risponde di nuovo, riprova la chiamata: pi si ricollega da solo. Se il server MCP
  resta scollegato, chiedi all'utente di lanciare `/mcp reconnect hindsight`.
- Se resta irraggiungibile, dillo all'utente in una riga e prosegui con gli strumenti locali. Non
  avviare un server Hindsight locale.
- `recall` vuoto subito dopo un `retain`: l'estrazione è asincrona. Controlla
  `get_operation(operation_id)` finché è `completed`, poi ripeti il recall.

## Per approfondire

I file di riferimento sono quelli della skill Hindsight di Trinity, in
`~/.claude/skills/trinity/skills/hindsight/references/`:

| Cosa devi fare                                                                                        | File                                                                       |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Ricostruire cosa abbiamo fatto, deciso o configurato, quando l'utente chiede di consultare la memoria | `consultare-memoria.md`                                                    |
| Lavorare su server, tunnel, bank, mental model, Control Plane o su un guasto                          | `setup.md` (descrive anche gli hook di Claude Code, che in pi non ci sono) |
| Consultare i parametri di retain, recall e reflect                                                    | `hindsight-docs/references/developer/api/`                                 |
| Progettare la memoria di un'applicazione: bank config, tag schema, integrazione                       | `hindsight-architect/SKILL.md`                                             |
