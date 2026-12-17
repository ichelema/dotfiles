---
description: "Ciclo completo e senza presidio di una o più issue Linear, una dopo l'altra; per ogni issue worktree, implementazione fino alla PR, semplificazione, verifica, review singola o loop di review e fix, pulizia dei worktree di review e commento su Linear; alla fine report. Non fa il merge."
argument-hint: "<review|loop> <source-branch> <issue-id...>"
---

<!-- pi:cmd /issue-cycle $ARGUMENTS -->

Porta le issue Linear indicate dal worktree fino alla PR recensita e corretta, eseguendo per ogni
issue gli step di `~/.pi/agent/prompts/`. Pi espande i template
solo dall'editor: non puoi invocare gli step come slash command. Per ogni step leggi il
file e seguilo con gli argomenti indicati qui al posto di `$ARGUMENTS`.

Il merge resta all'utente: questo command non lo fa mai.

## Gestione della sessione e del worktree

Questo command è il **coordinatore**: i comandi degli step vengono letti e seguiti nella
stessa sessione, non invocati come nuove sessioni di pi.

- Per ogni issue, individua il worktree esistente con `git worktree list --porcelain` e la
  regola di localizzazione di `2_work-issue.md`. Non crearne un secondo.
- In pi la sessione non entra mai in un worktree: ogni comando bash parte in una shell
  nuova. Un comando che deve girare dentro il worktree di implementazione si scrive
  `cd "<wt-path>" && <comando>` nello stesso comando, oppure con `git -C "<wt-path>"`,
  come in «Comandi dentro il worktree» di `2_work-issue.md`.
- I reviewer lavorano nei propri worktree detached attraverso path assoluti.
- Le operazioni di pulizia dei worktree detached dello step 5 non devono
  rimuovere il worktree di implementazione.
- Alla fine di **ogni issue**, anche se interrotta, termina i processi avviati
  per quell'issue. Conserva worktree, branch e modifiche.

La fine di una issue non è lo step `5_remove-worktree`: il worktree di implementazione sarà
rimosso soltanto dopo il merge, su richiesta dell'utente.


## Uso

```
/issue-cycle review master ICH-170              # una issue, review singola
/issue-cycle loop master ICH-97 ICH-98          # due issue in serie, loop review e fix
```

## Esecuzione senza presidio

L'utente lancia questo command e non è davanti al PC: nessuno può rispondere. Le regole di questa
sezione hanno la precedenza su ogni «chiedi» e «attendi» degli step, anche quando un «fermati» li
precede. Un «fermati» senza richiesta all'utente resta valido, con due precisazioni:

- interrompe solo il ciclo della issue corrente, come un caso grave;
- le condizioni di uscita del loop dello step 4 chiudono il loop, non il ciclo: prosegui con lo
  step 5.

- Non fare domande all'utente e non chiudere il turno per aspettare una risposta.
- Quando uno step dice di chiedere, scegli l'opzione più prudente e dentro lo scope della issue,
  annotala come `[decisione]` con il motivo e prosegui. Non sostituire mai un consenso
  esplicito a scartare lavoro o cancellare branch: senza quel consenso non procedere.
- Dubbi, specifiche ambigue, problemi non risolti e finding non fixati non fermano il ciclo:
  annotali come `[questione]`.

Oltre agli stop espliciti degli step, interrompi la issue in questi casi gravi:

1. il lavoro richiede modifiche fuori dal perimetro della issue (altri moduli, architettura,
   dipendenze nuove, dati esterni diversi dalla issue);
2. il passo successivo è distruttivo o irreversibile e gli step non lo prevedono: perdita di
   modifiche non committate, `--force`, `-D`, `reset --hard`, cancellazione di branch remoti;
3. la sicurezza è a rischio: segreti nel codice o nei log, permessi, credenziali;
4. lo stato Git non è quello atteso e proseguire può danneggiare lavoro altrui (worktree o branch
   già esistenti, working tree sporco, SHA della PR diverso);
5. la verifica dello step 2c dà `FAIL`: recensire codice che non funziona spreca la review.

Dopo un'interruzione non modificare più i file né lo stato Git del worktree di quella issue:
annota lo step raggiunto, il motivo e il comando del singolo step che permette di riprendere.
Esegui comunque la pulizia dei processi prevista in «Gestione della sessione
e del worktree», poi passa alla issue seguente.

## Validazione degli argomenti

Dividi `$ARGUMENTS` in token separati da spazi:

- il primo token è la modalità di review: `review` (step 3) oppure `loop` (step 4);
- il secondo token è il source branch;
- gli issue ID sono i token successivi nella forma `<TEAM>-<numero>` (es. `ICH-97`), almeno uno.

Se la modalità non è `review` o `loop`, se non c'è nessun issue ID o se resta un token non
classificato, fermati e mostra:

`/issue-cycle <review|loop> <source-branch> <issue-id...>`

## Registro

Il registro è un file che conserva decisioni, questioni aperte ed esiti anche quando pi
compatta la conversazione. Crealo subito dopo la validazione degli argomenti:

```bash
log_dir="$HOME/.pi/agent/tmp/issue-cycle"; mkdir -p "$log_dir"
log="$(mktemp "$log_dir/$(date +%Y%m%d-%H%M)-<issue-id...>-XXXXXX.md")" || exit 1
printf '# issue-cycle %s %s\n' "<review|loop>" "<source-branch>" > "$log"
```

Ogni «annota» di questo command significa: aggiungi subito una riga al registro, nel momento in cui
la decisione o il problema avviene, non alla fine. Una riga per voce, sotto l'intestazione della
issue corrente:

```
- [decisione] step <N>: <scelta> — <motivo>
- [questione] step <N>: <problema> (<file>:<riga> se disponibile)
- [interruzione] step <N>: <motivo> — riprendi con <comando>
- [fallito] step <N>: <operazione> — completa con <comando>
- [esito] PR <url>, semplificazione <n> fix, verifica <verdetto>, review <round> round, <n> fix,
  residui <severità e destinazione di ognuno>
```

Il tag decide dove la voce finisce nel report finale:

- `[decisione]`: una scelta presa al posto dell'utente che non blocca il merge. Finisce in «Da
  sapere», solo se l'utente può volerla cambiare.
- `[questione]`: un problema che l'utente deve guardare prima del merge. Rende la issue ⚠ e
  finisce in «Cosa fai ora».
- `[interruzione]` e `[fallito]`: finiscono in «Cosa fai ora» con il loro comando.

Aggiungi sempre in append (`cat >> "$log" <<'EOF' … EOF`), mai riscrivendo il file. Dopo una
compattazione della conversazione, rileggi il registro per sapere a quale issue e a quale step sei
arrivato.

## Controlli iniziali

Esegui questi controlli una volta sola, prima della prima issue.

### Scope delle issue

Leggi ogni issue con `~/.pi/agent/skills/linear/scripts/linear.py query`, in sola lettura.
Una issue che non richiede modifiche a un repository Git (configurazione di tool esterni, ricerca,
pulizia di Linear, note fuori dai repo) non entra nel ciclo: toglila dalla lista, non toccare il
suo stato e annotala sotto l'intestazione `## Escluse` con il motivo. Se non resta nessuna issue,
fermati.

### Modello di implementazione

L'implementazione la fa questa sessione, anche quando la delega a `Implementer`: l'agente
eredita il modello della sessione.

Il modello della sessione lo leggi con `printf '%s/%s\n' "$PI_PROVIDER" "$PI_MODEL"`.
Se la sessione gira sullo stesso modello di un reviewer (`fable` in `review`; in `loop` `sol`,
oppure `fable` o il modello indicato da `AGENTS.md` o `CLAUDE.md` del progetto), annota come
`[decisione]` che
quella review gira sullo stesso modello che ha scritto il codice ed è meno indipendente. In `loop`
questo controllo sostituisce quello di `4_review-fix-loop.md`.

## Ciclo per issue

Lavora le issue in serie, nell'ordine ricevuto, una alla volta. Inizia la issue seguente solo
quando il ciclo della issue corrente è finito o interrotto. Non lanciare in parallelo step di issue
diverse.

Ogni issue ha il suo worktree, il suo branch e la sua PR, e parte da `<source-branch>`. Nei passi
sotto, `<issue-id>` è la issue corrente. Se la issue è bloccata da un'altra issue della lista, il
suo codice non è nel branch (nessun merge): applica la regola dello step 2 sulle dipendenze.

All'inizio di ogni issue aggiungi al registro l'intestazione `## <issue-id>`. Alla fine del ciclo,
anche dopo un'interruzione, aggiungi la riga `[esito]`.

Alla fine del ciclo, anche dopo un'interruzione, termina i processi avviati per la issue, come in
«Gestione della sessione e del worktree».

### Step 1 — worktree

Leggi e segui `~/.pi/agent/prompts/1_create-worktree.md` con
`<source-branch> <issue-id>`. Se il prefisso è ambiguo, usa `improvments` e annotalo come
`[decisione]`.
Mostra la tabella finale senza il blocco «Prossimo passo».

Dopo la creazione verifica che il nuovo worktree sia registrato da Git.

### Step 2 — implementazione e PR

Leggi e segui `~/.pi/agent/prompts/2_work-issue.md` con `<issue-id>`.
Con le regole senza presidio:

- mostra il piano e prosegui senza attendere l'ok;
- se la issue è bloccata da issue non completate, implementa solo la parte che non dipende dal
  blocco e annota il resto come `[questione]`;
- se le specifiche sono contrastanti, scegli l'interpretazione più conservativa e annotala come
  `[decisione]`;
- se i test falliscono e non riesci a correggerli dentro lo scope, apri comunque la PR, dichiaralo
  nella descrizione e annotalo come `[questione]`;
- se un subagente riporta una scelta aperta, interrompi la issue quando la scelta rientra in un
  caso grave; altrimenti scegli l'opzione più prudente dentro lo scope, annotala come
  `[decisione]` e fai completare il lavoro. Annota come `[decisione]` anche le deviazioni dal piano
  che l'utente può voler cambiare.

Della sezione «Non fare il merge» resta il divieto di merge, non lo stop standalone: si prosegue da qui
con gli step 2b e 2c, poi con la review eseguita da reviewer in contesti separati.
Mostra la tabella finale senza il blocco «Prossimo passo».

### Step 2b — semplificazione

Leggi e segui `~/.pi/agent/prompts/2_work-simplify.md` con
`<issue-id>`. Se i test sono rossi già prima di iniziare, salta lo step e annotalo come
`[questione]`: non è un'interruzione.

### Step 2c — verifica

Leggi e segui `~/.pi/agent/prompts/2_work-verify.md` con `<issue-id>`.
Non salvare la ricetta: lasciala nel report e annotala come `[decisione]`. Con `BLOCKED` annota il
verdetto come `[questione]` e prosegui: l'app non è stata provata. Con `SKIP` il verdetto va solo
nella riga `[esito]`. Con `FAIL` interrompi il ciclo della issue (caso grave 5).

### Step 3 o 4 — review

Non fare tu la review: hai scritto il codice, e il reviewer deve partire da un contesto pulito.

- `review`: lancia il reviewer come dicono le sezioni «Validazione degli argomenti» e «Lancio del
  reviewer» di `~/.pi/agent/prompts/3_independent-review.md`, con gli
  argomenti `<issue-id> model=fable-xhigh verify=sol-high`: `Reviewer` su `fable-xhigh`, verify su
  `sol-high`. Il subagente crea il worktree di review e lo lascia: lo rimuovi tu allo step 5.
  Sui finding del report applica le sezioni «Triage dei finding» e «Fix minimi e chirurgici» di
  `~/.pi/agent/prompts/4_review-fix-loop.md`. Un solo round:
  dopo i fix non lanciare una nuova review.
- `loop`: leggi e segui `~/.pi/agent/prompts/4_review-fix-loop.md` con
  `<issue-id>`. Un finding che non si risolve con un fix minimo va annotato come
  `[questione]`, non in una domanda.

Se un reviewer restituisce il verdetto `BLOCCATO: INFORMAZIONI INSUFFICIENTI`, quella review non
è avvenuta: non applicare fix sul suo report e annota come `[questione]` cosa manca.
Lo stesso vale se un agente atteso non consegna il report: la review resta incompleta.

### Step 5 — pulizia dei worktree di review

Non fare il merge e non rimuovere il worktree di implementazione: lo step 5 rifiuta un branch non
mergiato, e il merge resta all'utente.

Controlla con `git worktree list --porcelain` i path esatti dei worktree detached creati per
questa review. Non rimuovere residui preesistenti o di provenienza incerta: segnalali.
Per ciascun worktree residuo di questa esecuzione, leggi e segui
`~/.pi/agent/prompts/5_remove-worktree.md` con nome del worktree = quel nome.
Cancella la cartella di appoggio `$HOME/.pi/agent/tmp/<nome>`, dove `<nome>` è il nome della
directory del worktree di review, solo se creata da questa review. Scrivi `rm -rf` come comando a
sé, con il percorso per intero: `rm -rf "$HOME/.pi/agent/tmp/<nome>"`. La permission policy di pi
lascia passare `rm -r` solo così: sotto `$HOME/.pi/agent/tmp`, senza altre variabili, `~`, glob,
cicli o `$(…)`. Se restano file
di provenienza incerta, ignorati, non tracciati o modificati, non
rimuovere nulla e annotalo come `[fallito]`; mai `--force`.

Usa la rimozione Git prevista dallo step 5, passando il path esatto.
Terminata la pulizia dei review worktree, completa il commento Linear e il
registro. Non rimuovere mai il worktree di implementazione in questo ciclo.

### Commento su Linear

A fine ciclo, anche dopo un'interruzione, pubblica sulla issue un commento breve, nella lingua delle
issue del progetto Linear, con
`linear.py`, costruito dalle righe del registro sotto `## <issue-id>`: link della PR (se esiste),
esito di semplificazione, verifica e review, decisioni prese in autonomia, questioni aperte e, se
il ciclo è interrotto, lo step raggiunto e il motivo. Chiudi con
`Non mergiato: il merge resta all'utente.` oppure `Not merged: merge is left to the user.` Se la
pubblicazione fallisce, annotala come `[fallito]` con il comando che la ripete.

Regole Linear valide per tutto il ciclo:

- non spostare la issue in Done: senza merge il lavoro non è finito, e dopo il merge lo stato lo
  aggiorna l'automazione GitHub → Linear;
- non modificare titolo, parent, label o project della issue.

## Report finale

Stampalo dopo l'ultima issue. Costruiscilo rileggendo il registro, non dalla memoria della
conversazione. Il report lo legge una persona, che deve capire in pochi secondi cosa fare: mostra
solo esiti e azioni, il resto resta nel registro. In quest'ordine:

1. **Una riga per issue**, con simbolo, issue, esito e PR:
   - `✓ ICH-325 pronta per il merge — PR #12 (2 fix dalla review)`
   - `⚠ ICH-326 da guardare prima del merge — PR #13 — <la questione in una frase>`
   - `✗ ICH-327 interrotta allo step 2c — <motivo in una frase>`

   `✗` ha precedenza se il ciclo è interrotto; altrimenti usa `⚠` se ci sono `[questione]`
   e `✓` se non ce ne sono. Le issue escluse dallo scope vanno in una sola riga:
   `Escluse: <issue-id> (<motivo>)`.
2. **Cosa fai ora**: le azioni numerate, nell'ordine in cui farle:
   - per ogni issue `⚠`, prima le sue righe `[questione]`, come decisione o azione, con
     `file:riga` quando disponibili;
   - solo a review completata e senza `BLOCKER` o `HIGH` aperti (riga `[esito]`),
     per le PR `✓` o `⚠` (per queste ultime, dopo aver risolto le questioni), i comandi in
     un blocco:
     ```bash
     gh pr merge "<branch>" --merge
     ```
     poi `/5_remove-worktree <prefix>+<base-name>`;
   - per ogni issue `✗`, il comando della riga `[interruzione]`;
   - per ogni riga `[fallito]`, il comando che completa l'operazione.
3. **Da sapere**: solo le righe `[decisione]` che l'utente può voler cambiare (per esempio
   un'interpretazione della specifica). Una riga ciascuna. Ometti
   la sezione se è vuota.
4. In fondo, una riga con il path del registro: `Dettagli: <path>`.

Non scrivere branch, numero di round, worktree rimossi, esito della semplificazione o commenti
Linear pubblicati: sono nel registro e nel commento sulla issue.
