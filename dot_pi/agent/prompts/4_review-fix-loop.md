---
description: "Due review indipendenti in parallelo (di default Reviewer su Fable e su GPT, modelli e round scelti dagli argomenti) su worktree isolati, loop di fix minimi e report finale"
argument-hint: "<issue-id...> [round=N] [model=<reviewer>[,<verify>]] [model2=<reviewer>[,<verify>]] [lastcheck=<modello>]"
---

<!-- pi:cmd /4_review-fix-loop $ARGUMENTS -->

Esegui due review indipendenti e parallele della PR delle issue indicate su worktree isolati, poi
applica i fix dei finding reali in un loop di al massimo `rounds` round (default 3). In uscita,
smista i finding residui (fix, issue Linear o PR in draft) senza perderne nessuno e scrivi un report
sintetico.

Le due review usano lo stesso prompt del reviewer su due modelli diversi, scelti dagli argomenti.
Senza argomenti la review `opus` gira su Fable e la review `gpt` su GPT-6.2 Sol, tutte e due con
l'agente `Reviewer`.

## Validazione degli argomenti

Risolvi argomenti e modelli con lo script, passandogli ogni token di `$ARGUMENTS` come argomento
separato:

```bash
bun "$HOME/.pi/agent/prompts/script/review-loop-models.mjs" <token...>
```

I token sono:

- gli issue ID, almeno uno, nella forma `<TEAM>-<numero>` (es. `ICH-72`);
- `round=<N>`, facoltativo: il numero massimo di round di review, compreso il round di verifica,
  da 1 a 5 (default 3);
- `model=<reviewer>[,<verify>]`, facoltativo: reviewer e verify della review `opus` (default Fable
  thinking xhigh, verify DeepSeek Flash thinking high);
- `model2=<reviewer>[,<verify>]`, facoltativo: reviewer e verify della review `gpt` (default
  GPT-6.2 Sol thinking high, verify Sonnet thinking high);
- `lastcheck=<modello>`, facoltativo: il reviewer del round di verifica (default lo stesso GPT della
  review `gpt`).

I modelli si scrivono come in `/3_independent-review` (es. `fable-max`, `sol-high`,
`deepseek-flash`); senza verify resta quello predefinito della sua review. Se manca `model=` e
l'`AGENTS.md` o `CLAUDE.md` del progetto caricato in questa sessione indica un modello o un thinking
per `Reviewer`, aggiungi agli argomenti `model=<modello>-<thinking>`: quello che il file non indica
resta `fable` o `xhigh`.

Se lo script esce con errore, mostra il suo messaggio e fermati: dice cosa correggere. Altrimenti
stampa un JSON su una riga: `issues` sono gli issue ID, `rounds` il numero massimo di round, `opus`
e `gpt` le due review, ognuna con `reviewer` e `verify`, e `lastcheck` il reviewer del round di
verifica. `warnings`, se c'è, dice cosa lo script ha ignorato o non ha potuto verificare. Lo script
rifiuta una review con il verify sullo stesso modello del reviewer e due review con lo stesso
reviewer.

## Localizzazione del worktree e della PR

Non ricostruire il prefisso: ricava il worktree dallo stato reale di Git.

```bash
git worktree list --porcelain
```

Cerca l'entry il cui branch termina esattamente con `/<base-name>`, dove `<base-name>` segue la
regola dello step 1: una sola issue → `<issue-id>` (es. `improvments/ICH-84`); più issue →
prefisso team una sola volta, poi i numeri delle successive (es. `improvments/ICH-97-98`). Da quella
entry ricava `<wt-path>` e `<branch>`.

Se non esiste, fermati: il worktree di implementazione va creato prima con `/1_create-worktree`.

Verifica che esista una PR aperta per `<branch>`:

```bash
gh pr view "<branch>" --json url,state,title -q '.url'
```

Se non esiste, fermati e chiedi all'utente di aprirla o di passarti l'URL: la review parte dalla PR,
non da un branch orfano.

## Sessione e worktree di implementazione

In pi ogni comando parte in una shell nuova, dalla directory della sessione: la sessione non entra
mai in un worktree. Resta nel checkout principale mentre crea i worktree di review, lancia i
reviewer e li rimuove.

Sul worktree di implementazione lavora solo quando devi modificarlo (fix, test, commit e push), con
`git -C "<wt-path>"`, `mise -C "<wt-path>"` e path assoluti sotto `<wt-path>`. Quando un comando
deve girare dentro il worktree scrivi `cd "<wt-path>" && <comando>` nello stesso comando, come in
«Comandi dentro il worktree» di `2_work-issue.md`.

I due worktree detached dei reviewer sono **separati**: dalla sessione principale non eseguirvi
comandi con `cd`. Ogni subagente lavora esclusivamente nel proprio `<review-wt-path>`.
Prima di rimuoverli assicurati che i reviewer abbiano terminato e che nessun processo abbia
come directory corrente uno dei due worktree temporanei.

## Round di review parallela

Per ogni round:

1. Crea due worktree di review isolati e detached (senza branch: il reviewer non committa), uno per
   reviewer, con path assoluti in formato Windows (`D:/...`) su Windows/MSYS2:
   ```bash
   git -C "<wt-path>" fetch origin
   repo_root="$(git -C "<wt-path>" rev-parse --path-format=absolute --git-common-dir)"; repo_root="${repo_root%/.git}"
   command -v cygpath >/dev/null && repo_root="$(cygpath -m "$repo_root")"   # solo Windows/MSYS2
   sha="$(git -C "<wt-path>" rev-parse --verify "origin/<branch>^{commit}")"
   git -C "<wt-path>" worktree add --detach "$repo_root/.pi/worktrees/review+<base-name>-gpt" "$sha"
   git -C "<wt-path>" worktree add --detach "$repo_root/.pi/worktrees/review+<base-name>-opus" "$sha"
   ```
   Se una delle directory esiste già (round precedente non ripulito), fermati. Non toccare il file
   `.git` dentro i worktree.
2. Fai eseguire la review sui due worktree in parallelo, uno per reviewer, con argomenti
   `<issue-id...> <review-wt-path>`. Ogni reviewer scrive i file di appoggio solo in
   `$HOME/.pi/agent/tmp/<nome>`, dove `<nome>` è il nome della directory del suo worktree di review
   (es. `review+<base-name>-opus`), mai altrove.
   - review `opus`: lancia il reviewer di `opus.reviewer` del JSON; nel prompt digli di leggere
     `~/.pi/agent/prompts/subagents/review.md` e di seguirlo con quegli
     argomenti;
   - review `gpt`: lancia il reviewer di `gpt.reviewer`, con lo stesso prompt.

   `opus` e `gpt` restano solo le etichette delle due review e dei loro worktree, qualunque sia il
   modello. Per lanciare un reviewer del JSON usa il tool Agent con `subagent_type: Reviewer`, con
   `model` e `thinking` del suo oggetto e `run_in_background: false`.

   Aggiungi al prompt di ogni review la riga sul verify, dal suo oggetto `verify`: «Per il verify
   usa `subagent_type: Reviewer` con `model: <model>` e `thinking: <thinking>`».

   Nei prompt chiedi solo i test mirati a riprodurre i candidati, non la suite completa:
   quella la esegue il coordinatore, una volta per round, prima dei fix.

   Dal secondo round aggiungi a entrambi i prompt la lista degli scarti dei round precedenti (vedi
   «Triage dei finding»), uno per riga con file, simbolo o snippet e motivo, e questa istruzione:
   «Se un tuo candidato coincide con uno di questi scarti, controlla il motivo nel codice attuale:
   se regge, metti il candidato in `REFUTED` citando la riga che lo prova; se non regge,
   riproponilo e spiega perché il motivo non vale più».

   Lancia le due Agent nello stesso messaggio, ciascuna con `run_in_background: false`: girano in
   parallelo e ricevi i due report completi. Se il modello di questa
   sessione (lo leggi con `printf '%s/%s\n' "$PI_PROVIDER" "$PI_MODEL"`) coincide con il reviewer
   di una delle due review, segnalalo: quella review gira sullo
   stesso modello che scrive i fix, e di solito anche il codice dello step 2, ed è meno
   indipendente. Lo stesso vale per il reviewer del round di verifica.

3. Raccogli i due report. I reviewer scrivono il report descritto in `subagents/review.md`,
   con le prove che servono al triage. Se manca un report
   atteso o è `BLOCCATO`, il round è incompleto: pulisci i worktree creati, conserva
   i finding validi e segnala la review da ripetere. Non dichiarare la PR pronta.
4. Rimuovi i due worktree senza `--force`, leggendo e seguendo
   `~/.pi/agent/prompts/5_remove-worktree.md` (pi espande i template solo dall'editor: non puoi
   invocarlo come slash command), con nome del worktree = `<review-wt-path>`. Le cartelle di
   appoggio stanno fuori dai worktree e i reviewer non le cancellano: cancellale tu, con un solo
   `rm -rf` come comando a sé e i due percorsi scritti per esteso. La permission policy di pi
   lascia passare `rm -r` solo così: sotto `$HOME/.pi/agent/tmp`, senza altre variabili, senza `~`,
   senza glob, cicli o `$(…)`.

   ```bash
   rm -rf "$HOME/.pi/agent/tmp/review+<base-name>-gpt" "$HOME/.pi/agent/tmp/review+<base-name>-opus"
   ```

Le review sono read-only: nessun reviewer modifica file.

## Triage dei finding

Fondi i due report. Un finding presente in entrambi (stesso difetto, stesso punto, stesso motivo)
va tenuto una volta sola, con lo scenario più concreto, l'esito più forte (`CONFIRMED` prevale su
`PLAUSIBLE`) e la severità più alta, segnando che l'hanno trovato tutti e due.

Per ogni finding decidi se è reale e merita un fix:

- il meccanismo è verificabile nel codice, non è un'ipotesi; un innesco incerto (`PLAUSIBLE`) non
  basta per scartarlo;
- l'innesco rientra nell'uso normale del progetto: se non è così, con una prova come per
  `UNREALISTIC` in `subagents/review.md`, non fixarlo e riportalo nel commento sulla PR;
- è un difetto o una violazione di requisito, non una preferenza stilistica;
- è dentro lo scope delle issue.

L'accordo dei due reviewer è un segnale forte ma non una prova: verifica comunque ogni finding nel
codice, partendo dalla prova del report (`file:riga`, scenario ed esito del verify) invece di rifare
l'analisi da zero. La discordanza non è un motivo per scartare: se l'altro reviewer ha confutato lo
stesso candidato (riga `REFUTED` in «Aspetti verificati senza anomalie») o l'ha messo tra gli
`UNREALISTIC` in «Rischi residui», confronta le due prove nel codice. Scarta le preferenze
stilistiche e, solo con una prova come per `REFUTED`, i falsi
positivi: la riga che contraddice il finding, la guard che lo gestisce o l'invariante che lo rende
impossibile. Tieni la lista degli scarti, ognuno con file, simbolo o snippet e il motivo in una
riga. Nel loop la passi ai reviewer dal secondo round e la riporti nel commento sulla PR.

Per ogni finding reale controlla anche la severità: confronta l'impatto dimostrato dallo scenario
con le definizioni della sezione «Findings» di
`~/.pi/agent/prompts/subagents/review.md`. Se non corrispondono, correggi
la severità e annota quella originale e il motivo in una riga; nel commento sulla PR scrivila
accanto al finding.

## Fix minimi e chirurgici

### Causa prima del fix

Prima di scrivere codice, scrivi per ogni finding reale il meccanismo, in una riga: quale codice
produce il difetto e perché, non dove appare. Poi raggruppa i finding con lo stesso meccanismo.

Ogni gruppo ha un punto della causa: il metodo o la riga in cui il difetto nasce per tutti i
finding del gruppo. Il fix va lì, anche quando il `file:riga` dei finding indica altri punti.

Tratta come gruppo anche un finding singolo quando:

- il suo `file:riga` o il suo scenario passano per codice scritto o cambiato da un fix di una
  review precedente (`git log` sul file, commit successivi alla prima review): quel fix ha
  probabilmente spostato il difetto, e il punto della causa è il fix, non il punto del finding;
- la sua direzione di fix aggiunge codice in un modulo diverso da quello in cui la PR introduce
  il comportamento, per compensarlo (per esempio un ripristino in un componente per un metodo
  che scrive stato a ogni chiamata).

Se il punto della causa si corregge con una modifica piccola, quella è il fix minimo del gruppo,
anche se tocca righe che nessun finding cita. Togliere il codice di un fix di review precedente
non è un refactoring. Se il punto della causa non si corregge con una modifica piccola, non
applicare fix nei punti dei sintomi: tratta il gruppo come finding residuo e scrivi il
meccanismo.

Nel report dei fix scrivi, prima della tabella dei finding, una riga per gruppo: meccanismo,
punto della causa e finding coperti.

### Regole dei fix

Sul worktree di implementazione `<wt-path>`, applica solo i finding reali:

- prima della serie di fix verifica branch attivo, `status --short` vuoto e,
  dopo il fetch, HEAD locale e `origin/<branch>` uguali allo SHA recensito;
  se un controllo fallisce non modificare né pushare;
- esegui una sola volta per round la suite completa e i controlli rilevanti, allo SHA recensito
  e prima di applicare fix: se sono rossi non fixare, non pushare e segnala il blocco;
- lavora sul worktree di implementazione come in «Sessione e worktree di
  implementazione»; non lavorare nei worktree detached dei reviewer;
- comandi sempre con `git -C "<wt-path>"`, `mise -C "<wt-path>"` e path assoluti;
- la minima modifica nel punto della causa che risolve il difetto per tutta la sua classe (gli
  input che seguono la stessa regola del caso del report), non solo per l'esempio del report;
- nessun refactoring, nessuna riscrittura, nessun cambio di architettura;
- ogni riga modificata è riconducibile a un finding verificato, al punto della causa del suo
  gruppo o a una riga `Paths:` o `Outputs:` del suo commit;
- nel corpo del commit di ogni fix scrivi sempre quattro righe, con `none` quando una riga non
  serve: un fix è codice nuovo, e i suoi difetti nascono da quello che lascia scoperto o cambia.
  Le chiavi restano in inglese, il testo segue la lingua di Git del progetto:
  - `Invariant:` la regola che vale dopo il fix, scritta sullo stato e non sul caso del report
    (per esempio «un rifiuto è l'ultimo risultato di ogni elemento che blocca», non «il comando
    singolo scrive il rifiuto»);
  - `Paths:` gli altri punti del codice e gli altri stati in cui la stessa regola deve valere: le
    varianti dello stesso comando o della stessa API, lo stato lasciato da un'interruzione o da
    un errore e, se il fix cambia un metodo con effetti collaterali chiamato da altri punti, la
    mappa dei chiamanti per il codice nuovo (criterio in `2_work-issue.md`). Ognuno ha un test
    che lo percorre, oppure il motivo per cui il fix non lo tocca;
  - `Outputs:` le uscite che descrivono il comportamento cambiato: codici di uscita o di stato,
    messaggi, output strutturato, file di stato, documentazione e specifica del progetto.
    Aggiornale nello stesso commit; se il fix cambia il calcolo di un'uscita, provala con ogni
    esito possibile;
  - `Protection:` se il fix toglie o allenta un blocco, un controllo, una validazione o un
    rifiuto, il caso peggiore che ora passa, con un test scritto prima del fix;
- commit nella lingua di Git del progetto Linear, uno per fix logico;
- prima del push rilancia test e controlli pertinenti; se falliscono non pushare
  né avviare un round sul vecchio SHA, e segnala il blocco. Se passano, pusha i fix.

Se un finding non si risolve con un fix minimo, non improvvisare una soluzione più ampia: trattalo
come finding residuo (sezione "Finding residui").

## Loop

Ripeti round → triage → fix finché un round completo non produce alcun finding da fixare, con un
massimo di `rounds` round di review, compreso il round di verifica. Nei round che proseguono fixa tutti
i finding reali con fix minimo, `LOW` compresi, tranne i `LOW` `PLAUSIBLE`: quelli vanno solo nel
commento sulla PR. Nelle condizioni di uscita applica «Finding residui».

Esci dal loop e passa ai finding residui se:

- il round ha solo finding reali `LOW` (severità del triage): fixali, poi al posto di un nuovo
  round completo esegui il round di verifica (sezione «Round di verifica»), se resta un round;
- hai completato la review dell'ultimo round consentito (`rounds`): i suoi finding sono finding
  residui;
- due round consecutivi ripropongono lo stesso finding già scartato come falso positivo (i due
  reviewer non convergono: disaccordo di fondo);
- un fix ne introduce un altro a valanga (il fix non era minimo).

Non avviare mai più di `rounds` round di review.

## Round di verifica

Un solo reviewer: `lastcheck` del JSON, lanciato come i reviewer del passo 2 di «Round di review
parallela», senza la riga sul verify.
Crea il worktree `review+<base-name>-verify` come nel passo 1 di «Round di review parallela», allo
SHA dei fix pushati. Nel prompt passa i finding fixati, con il loro commit, e lo SHA recensito dal
round precedente. Chiedi di leggere solo `<SHA recensito>..<SHA dei fix>`: per ogni fix, se
risolve il suo finding per tutta la classe, se introduce un difetto e se le righe `Invariant:`,
`Paths:`, `Outputs:` e `Protection:` del suo commit sono vere e complete nel codice e nei test.
Nessuna ricerca di nuovi finding fuori da quel diff, salvo il codice che serve a questi controlli.
I suoi finding sono finding residui. Pulisci e rimuovi il worktree come nel passo 4.

## Finding residui

Nessun finding si perde: ogni finding residuo finisce in un fix, in una issue Linear o nel commento
sulla PR. Gestisci i residui in quest'ordine:

1. `LOW` `CONFIRMED`: fixali subito come in "Fix minimi e chirurgici", senza un nuovo round di
   review. Un `LOW` `CONFIRMED` senza fix minimo diventa una issue come un `MEDIUM`. I `LOW`
   `PLAUSIBLE` vanno solo nel commento sulla PR.
2. `MEDIUM`: crea una issue Linear per finding.
3. `BLOCKER` e `HIGH`: la PR non è pronta. Mettila in draft con `gh pr ready "<branch>" --undo`; se
   il piano GitHub non supporta le draft, basta il commento.
4. Scrivi il commento sulla PR, sempre.

### Issue Linear

Crea le issue senza chiedere conferma, con `issueCreate` via
`~/.pi/agent/skills/linear/scripts/linear.py mutation`:

- team e progetto della issue di origine (quella nel cui scope cade il finding);
- titolo operativo e corpo con `Problem` e `Acceptance criteria` come in `/0_create-issue`, più file
  e righe del finding e il suo esito: `CONFIRMED`, oppure `PLAUSIBLE` con cosa rende incerto
  l'innesco;
- tipo `bug`; priorità `3` per `MEDIUM`, `4` per `LOW`;
- lingua delle issue del progetto Linear.

Collega ogni issue alla issue di origine con `issueRelationCreate` di tipo `related`, non con
`parentId`: una sub-issue può chiudersi in automatico con la issue padre al merge della PR. Rileggi
ogni issue creata e controlla che team, progetto e relazione siano salvati.

### Commento sulla PR

Scrivi un solo commento, nella lingua di Git del progetto Linear, con
`gh pr comment "<branch>" --body-file -` (corpo da stdin). Il commento elenca:

- i finding fixati, in breve;
- i `LOW` fixati senza review dopo l'ultimo round, segnati come non riverificati;
- i `BLOCKER` e `HIGH` aperti, con file e righe;
- le issue create, con link;
- i `LOW` `PLAUSIBLE` non fixati, con file e righe e cosa rende incerto l'innesco;
- i candidati `UNREALISTIC` dei report e i finding fuori dall'uso normale del triage, con file e
  righe e la prova in una riga;
- i finding scartati come falsi positivi, con il motivo in una riga.

Accanto a ogni finding fixato o aperto scrivi l'esito del verify, `CONFIRMED` o `PLAUSIBLE`.

## Report finale

Apri con **PRONTA PER IL MERGE** oppure **NON PRONTA** e il motivo in una frase.
Indica «PR in draft» solo se lo è davvero. Ometti le sezioni vuote.

- **Da risolvere prima del merge:** per ogni `BLOCKER` o `HIGH` aperto indica
  `file:riga`, effetto e correzione necessaria. Se manca un report atteso,
  i controlli falliscono o un push non riesce, la PR è **NON PRONTA**:
  indica il blocco reale e come riprendere, senza inventare un finding.
- **Fix pubblicati:** riporta l'esito dei controlli eseguiti e usa la tabella
  seguente solo per fix arrivati sulla PR. Per lo SHA breve usa la regola
  dei link Linear del «Report finale» di `2_work-simplify.md`. Segna un `LOW`
  corretto senza nuova review in questa tabella, non tra i finding aperti.

  | Cosa è cambiato | Commit |
  | --- | --- |
  | Descrizione della correzione | SHA breve |

- **Rinviati:** una riga per finding rinviato, con severità, problema e link
  alla issue Linear creata come `[<issue-id>](<url>)`.
- **Trade-off:** solo se introdotti da un fix.

Solo con la PR pronta, suggerisci `gh pr merge "<branch>" --merge` e, dopo il
merge, `/5_remove-worktree <prefix>+<base-name>`.
Chiudi con il link al commento sulla PR, se pubblicato, come `[commento sulla PR](<url>)`: lì restano i dettagli
e i falsi positivi. Nella prosa non elencare round o worktree rimossi.

## Uscita dal worktree di implementazione

In pi la sessione non entra nel worktree di implementazione: non c'è un'uscita da fare. Alla fine
del comando, anche nella catena `auto` e dopo un arresto anticipato, ferma i processi avviati da
questo comando, preservando worktree, branch e modifiche.

In un arresto anticipato rimuovi in sicurezza i worktree temporanei dei reviewer e le loro cartelle
di appoggio, se possibile, e segnala cosa resta da pulire.

Non eliminare automaticamente il worktree di implementazione: il merge e la sua rimozione
restano operazioni distinte e spettano al workflow previsto.
