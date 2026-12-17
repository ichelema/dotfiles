---
description: "Prende in carico una o più issue Linear e le implementa nel worktree creato allo step 1, fino alla PR (senza merge); con auto, dopo l'ok al piano prosegue da solo fino alla review"
argument-hint: "<issue-id...> [auto [review|loop]]"
---

<!-- pi:cmd /2_work-issue $ARGUMENTS -->

Prendi in carico le issue Linear indicate e implementale nel worktree già creato da
`/1_create-worktree`.

Il worktree e il branch esistono già: **non crearli, non ricrearli, non fare checkout nel repository
principale**.

## Validazione degli argomenti

Dividi `$ARGUMENTS` in token separati da spazi (maiuscole o minuscole non contano per le parole
chiave):

- se gli ultimi due token sono `auto` e poi `review` o `loop`, toglili: `<mode>` è `auto` e
  `<review-mode>` è l'ultimo dei due;
- altrimenti, se l'ultimo token è `auto`, toglilo: `<mode>` è `auto` e `<review-mode>` è `loop`;
- senza queste parole chiave `<mode>` è manuale.

I token restanti sono gli issue ID (almeno uno), nella forma `<TEAM>-<numero>` (es. `ICH-72`). Se
non resta nessun token o un token non ha quella forma, fermati e mostra:

`/2_work-issue <issue-id...> [auto [review|loop]]`

## Localizzazione del worktree

Non ricostruire il prefisso (`bug` / `improvments`) a partire dalla issue: è già stato deciso allo
step 1 e potrebbe essere stato scelto dall'utente. Ricava il worktree dallo stato reale di Git:

```bash
git worktree list --porcelain
```

Cerca l'entry il cui branch termina esattamente con `/<base-name>`, dove `<base-name>` segue la
regola dello step 1: una sola issue → `<issue-id>` (es. `improvments/ICH-72`); più issue →
prefisso team una sola volta, poi i numeri delle successive (es. `ICH-97` + `ICH-98` →
`improvments/ICH-97-98`). Il match sul branch esclude da solo
i worktree di review di `/4_review-fix-loop`: sono detached e non hanno una riga `branch`.

Da quella entry ricava:

- `<wt-path>`: la riga `worktree ...`, da usare poi ESATTAMENTE come stampata;
- `<branch>`: la riga `branch refs/heads/...`.

Se non esiste nessuna entry corrispondente, fermati e mostra:

`/1_create-worktree <source-branch> <issue-id...>`

Non cercare worktree simili, non riutilizzare un worktree di review, non lavorare nel repository
principale.

### Comandi dentro il worktree

Verifica **prima di iniziare**:

```bash
git -C "<wt-path>" rev-parse --abbrev-ref HEAD   # deve essere <branch>
git -C "<wt-path>" status --short                # deve essere vuoto
```

Se il working tree non è pulito, fermati ed elenca i file modificati. Le opzioni sono: committare,
mettere da parte con `git stash`, oppure annullare. Non decidere da solo e non eseguire mai
`git checkout .`, `git reset --hard` o `git stash` senza risposta: quel lavoro non versionato può
essere l'unica copia esistente.

In pi ogni comando parte in una shell nuova, dalla directory della sessione: la sessione non entra
mai nel worktree, e un `cd` dato come comando a sé non vale per il comando successivo. Quando un
comando deve girare dentro il worktree scrivi `cd "<wt-path>" && <comando>` nello stesso comando,
ogni volta. Per ogni comando Git usa `git -C "<wt-path>"`; per leggere, modificare e scrivere file
usa sempre path assoluti sotto `<wt-path>`.

I subagent devono ricevere esplicitamente `<wt-path>` e operare sui file di quel worktree, senza
creare worktree alternativi per l'implementazione di queste issue.

Non c'è un'uscita da fare. Quando la fase è davvero conclusa (o quando il lavoro viene interrotto
definitivamente), completa i controlli previsti e ferma i processi in background avviati nel
worktree: su Windows un processo che ha il worktree come cwd può impedirne la rimozione. Conserva
`<wt-path>`, branch e commit: l'eventuale rimozione del worktree spetta solo allo step dedicato del
workflow.

In modalità manuale ferma i processi dopo la verifica finale della PR. In modalità `auto` non
fermarli dopo la sola PR: fermali al termine della catena, **prima** di un eventuale step che
rimuova fisicamente il worktree.

## Recupero delle issue

Recupera ogni issue con `~/.pi/agent/skills/linear/scripts/linear.py query`, selezionando
i campi `relations` e `inverseRelations`.

Leggi:

- identificativo e titolo;
- descrizione e acceptance criteria;
- commenti rilevanti per l'implementazione (campo `comments`);
- relazioni e relazioni parent/sub-issue (campi `relations` e `inverseRelations`);
- lo stato corrente (campo `state { type }`).

### Dipendenze

Una issue è bloccata quando il suo campo `inverseRelations` contiene una relazione con `type`
`blocks`: il campo `issue` di quella relazione è la issue bloccante. Il campo `relations` elenca
invece le issue che questa issue blocca.

La query deve selezionare esplicitamente `inverseRelations`, con `type` e
`issue { identifier state { type } }`: senza, il campo non compare affatto, e una issue con dei
blocker è indistinguibile da una libera: è un falso negativo silenzioso, non un errore.

Se una delle issue è bloccata da una o più issue non completate:

1. NON iniziare l'implementazione.
2. Mostra quali issue la stanno bloccando e il loro stato.
3. Attendi una decisione esplicita dell'utente prima di procedere comunque.

Un blocco non è un divieto: l'utente può avere ragioni per procedere lo stesso — il lavoro bloccante
è quasi finito, o la parte da fare non dipende davvero da quella. Il compito qui è rendere quella
decisione informata, non prenderla.

## Segnalare l'inizio del lavoro

Il branch creato allo step 1 è `<prefix>/<base-name>`, **non** il `gitBranchName` fornito da Linear:
il collegamento automatico branch → issue non scatta. Per tutta l'implementazione la board non
mostra nulla, a meno che non lo segnali tu.

Una volta sola, prima di iniziare a modificare file:

- per ogni issue: se lo stato (`state { type }`) è `backlog` o `unstarted`, portala a **In
  Progress** con `issueUpdate`;
- se è già `started`, non toccarla: qualcuno ci sta già lavorando, oppure l'automazione è già
  intervenuta.

Da qui in poi non aggiornare più lo stato a mano. Dall'apertura della PR in poi subentra
l'automazione GitHub → Linear:

| Evento                                                 | Stato risultante |
| ------------------------------------------------------ | ---------------- |
| PR aperta                                              | In Progress      |
| PR pronta per il merge (check verdi, nessun conflitto) | In Review        |
| PR mergiata                                            | Done             |

Queste transizioni arrivano via webhook in pochi secondi. Una `issueUpdate` sugli stessi stati è nel
migliore dei casi ridondante, nel peggiore sovrascrive una transizione appena avvenuta.

## Piano prima dell'implementazione

Se il codice coinvolto non ti è familiare e prevedi di leggere più di 3 file che non hai già letto,
delega l'esplorazione a `Scoper`. Nel prompt passagli titolo, descrizione, criteri di
accettazione e commenti rilevanti delle issue, e il percorso del worktree. Il suo report è un input,
non una decisione: verifica a campione i file che indica. Se il report segnala il task come
complesso, leggi tu i file chiave prima di scrivere il piano.

Prima di modificare qualsiasi file mostra:

- le issue: ID e titolo, una per riga;
- branch e percorso del worktree;
- requisiti estratti dalla issue, come checklist verificabile, con la fonte di ogni riga: `issue`
  quando la issue o un suo commento lo scrive, `assunzione` quando lo deduci tu. Una riga
  `assunzione` con effetto funzionale (comportamento visibile, API, errori, dati) è una scelta
  dell'utente: l'ok al piano la approva. Le scelte tecniche ordinarie restano nel piano;
- breve piano di implementazione (file coinvolti e modifiche previste);
- se il piano cambia un metodo con effetti collaterali chiamato da altri punti (override di un
  metodo di una libreria, hook o callback, lettura che scrive stato), la mappa dei chiamanti:
  una riga per chiamante, nel repository e nelle dipendenze, compresi quelli indiretti (lambda,
  `send`, reader generati), con il momento della chiamata, lo stato in quel momento e il test che
  lo percorre, oppure il motivo per cui la modifica non lo tocca;
- gli invarianti, cioè le regole che devono valere sempre, ognuno con il suo test, e i casi che li
  mettono alla prova:
  - due requisiti, o un requisito e una protezione di uno strumento esterno, che si
    contraddicono su un caso che la issue non decide (per esempio «propaga le cancellazioni» e
    un blocco sulle cancellazioni grandi, quando si cancella un file di primo livello);
  - un controllo del codice che deve dare lo stesso esito dello strumento esterno (per esempio
    un confronto di file che lo strumento fa anche sui permessi);
  - ogni uscita di un passo che scrive stato (rifiuto prima dello strumento, errore, conflitto,
    interruzione fra due scritture), con lo stato che lascia;
  - un ordine di eventi che rende vecchio un controllo prima dell'azione che protegge;
  - un caso che le issue non decidono è una scelta dell'utente: scrivi le opzioni, ognuna con il
    suo caso peggiore, cioè l'input o la sequenza di eventi in cui fa più danni;
- comandi di test che intendi eseguire.

Prima di mostrare il piano, lancia `DeepReasoner` con le issue, le parti della specifica
che il piano cita e la bozza del piano, senza le tue conclusioni sui casi: il suo compito è trovare
i casi che rompono gli invarianti, come nell'elenco sopra, non proporre un'implementazione.
Lancialo con `run_in_background: false` e passagli `thinking` secondo l'effort che
`1_create-worktree` ha stimato in questa sessione (riga «Effort» della tabella): `Low` → `medium`,
`Medium` → `high`, `High` → `xhigh`. Se la stima non c'è, falla tu dalla bozza del piano
con i criteri di «Stima dell'effort» in `1_create-worktree.md`.
Aggiungi al piano i casi che trova, oppure scrivi in una riga perché il piano li copre già.

Mostra il piano **in italiano**, anche quando la issue è scritta in inglese: il piano è output a
schermo per l'utente, non contenuto destinato a Linear o al repository. Messaggi di commit, titolo
e descrizione della PR seguono la lingua di Git del progetto Linear (label `git:<xx>`, sezione
"Lingua" della skill `linear`). Cita pure i termini tecnici e le stringhe della issue nella loro forma originale.

Se le specifiche si contraddicono o ammettono letture che porterebbero a lavori sostanzialmente
diversi, chiedi all'utente prima di presentare il piano. Gli altri dubbi diventano righe
`assunzione` del piano: l'ok al piano le approva.

Mostra il piano ben definito, ordinato e chiaro. Non usare tecnicismi: spiega cosa cambia e perché
con parole semplici, comprensibili anche senza aver visto il codice. Fanno eccezione solo i nomi
di file, i comandi e le stringhe della issue, che ti servono per controllare il piano. Se utile,
usa elenchi puntati, sottosezioni e tabelle. Quando un diagramma Mermaid (un flusso, una sequenza
di passi) o un esempio concreto (un input e il risultato atteso, un prima e un dopo) rende il
piano più facile da capire, aggiungilo.

Attendi l'ok dell'utente sul piano prima di scrivere codice.

Dopo l'ok, se il piano contiene righe `assunzione` o decisioni dell'utente che la issue non scrive,
pubblicale in un solo commento su ogni issue che toccano: mutation `commentCreate` via
`~/.pi/agent/skills/linear/scripts/linear.py mutation`, nella lingua delle issue. La
review ricostruisce il contratto da Linear: una decisione che resta solo nel piano o nella PR non
la vede. Senza righe di questo tipo non pubblicare nulla. Vale anche in modo `auto`: è un commento
diverso da quello di `issue-cycle`, che resta escluso.

In modo `auto` aggiungi al piano la catena che seguirà dopo la PR (sezione «Modo auto») e la
modalità di review: dopo l'ok non farai altre domande.

## Implementazione

Obiettivo: implementare tutte le issue indicate.

Sei il lead.

Le analisi lunghe che conviene tenere fuori dal tuo contesto vanno a DeepReasoner; le
decisioni del piano restano tue. L'implementazione del piano che lascia aperte scelte locali va a
Implementer, lanciato senza il parametro `model`: deve ereditare il modello della sessione.
Quella già decisa, senza scelte aperte, va a FastWorker, salvo le modifiche piccole e già
note, che fai tu: scrivere l'handoff e controllarlo costa quanto farle. Se la sessione gira già
sul modello di FastWorker, fallo tu: FastWorker è lo stesso modello, e Implementer eredita il suo.
Non delegare ciò che le istruzioni del tuo modello dicono di fare da te (concorrenza, sicurezza,
migrazioni di dati, macchine a stati, API pubbliche).
Il lavoro ripetitivo in volume con una regola esatta va a BulkWorker.
Per una decisione di design con trade-off reali, chiedi lo stesso quesito anche a DeepSeek
(stesso prompt su un'altra famiglia di modelli): lancia i due agenti nello stesso messaggio,
ciascuno con `run_in_background: false`, e confronta le due conclusioni prima di scegliere.

Mantieni tutte le modifiche entro lo scope delle issue. Ogni riga modificata deve essere
riconducibile a un requisito di una delle issue: le deviazioni vanno segnalate all'utente, non
incluse in silenzio.

Un test che passa solo se evita un caso (un file in più, un altro ordine, un'altra opzione) segnala
un invariante rotto o una scelta che il piano non ha fatto: fermati e porta il caso all'utente, non
spostarlo nella preparazione del test. Scrivi questa regola anche nel prompt dei subagenti che
scrivono test.

Sono consentiti più commit quando rappresentano modifiche logiche distinte.

I messaggi di commit vanno scritti nella lingua di Git del progetto Linear.

Se nella radice del progetto c'è `CHANGELOG.md`, una modifica con un effetto visibile per chi usa
il progetto aggiunge la sua voce nella sezione `[Unreleased]`, sotto il titolo giusto (`Added`,
`Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`). Scrivi la voce nella lingua di quelle già
presenti e cita gli ID delle issue nudi (`ICH-14`), senza magic words. Refactor, test e modifiche
interne senza un effetto osservabile non hanno una voce. Se il progetto ha una sua regola sul
changelog, vale quella. Non creare `CHANGELOG.md` se non c'è, e non toccare il numero di versione
né i tag: il rilascio è un passo a parte, fuori da questo workflow.

Quando l'implementazione è terminata:

1. Esegui i test e i controlli rilevanti sul worktree: `mise -C "<wt-path>" run <task>`
   se il progetto li definisce, altrimenti il comando di test con path assoluti sotto `<wt-path>`.
2. Verifica che ogni requisito della checklist e ogni riga della mappa dei chiamanti siano
   coperti.
3. Controlla `git -C "<wt-path>" status --short --untracked-files=all`: se ci sono file non
   correlati alle issue, fermati e segnalali. Poi crea i commit mancanti aggiungendo i file per
   nome, mai con `git add -A` o `git add .`: `git -C "<wt-path>" add <file>...` e
   `git -C "<wt-path>" commit -m "..."`.
4. Esegui il push: `git -C "<wt-path>" push -u origin "<branch>"`.

Se i test falliscono, mostra l'output completo dell'errore prima di tentare un fix. Non aprire la PR
con i test rossi senza dirlo esplicitamente.

## Prima di scrivere il codice

Scrivi solo il codice che le issue richiedono. Prima di aggiungerne, riusa quello che esiste già:
funzioni del repository, libreria standard, piattaforma, dipendenze installate. Non aggiungere
astrazioni o dipendenze che le issue non chiedono; a parità di risultato, togliere codice è meglio
che aggiungerne.

Il minimo non riduce mai: lettura del codice prima di modificarlo, validazione degli input che
superano un confine di fiducia, gestione degli errori che altrimenti perdono dati, sicurezza,
accessibilità e ciò che l'utente ha chiesto espressamente.

## Pull Request

Determina il branch di default senza dipendere da `gh`, che nella shell dell'agente può non essere
loggato:

```bash
git -C "<wt-path>" symbolic-ref -q --short refs/remotes/origin/HEAD || git -C "<wt-path>" remote show origin | sed -n 's/.*HEAD branch: /origin\//p'
```

Crea una sola PR verso il branch di default. Se parti da un altro branch,
controlla il diff verso `<default>`: fermati se include lavoro fuori scope.
Per `gh pr create --base` usa il nome senza `origin/` (es. `master`):

```bash
gh repo view --json nameWithOwner -q .nameWithOwner
gh pr create -R "<owner/repo>" --base "<default senza origin/>" --head "<branch>" --title "..." --body "..."
```

### Magic words

Poiché il branch non contiene l'ID nel formato riconosciuto da Linear, il collegamento PR → issue
dipende interamente dalle magic words nel titolo o nel corpo. Senza, la PR resta scollegata e
nessuna transizione di stato avviene.

**Per chiudere** la issue al merge: `close` / `closes` / `fix` / `fixes` / `resolve` / `resolves` /
`complete` / `completes` / `implement` / `implements` (anche nelle forme `-d` e `-ing`).

    Fixes ICH-97
    Fixes ICH-98

Con più issue, una magic word per ogni issue, ciascuna sulla propria riga.

**Per collegare senza chiudere** — issue correlate, parent, contesto: `ref` / `refs` / `references`
/ `part of` / `related to` / `relates to` / `contributes to` / `toward` / `towards`.

    Refs ICH-100

Usa la forma non-closing quando la PR contribuisce a una issue senza esaurirla: la magic word
sbagliata chiude lavoro ancora aperto, e riaprirlo a mano perde la traccia dell'automazione. Non
usare mai una magic word verso una issue già chiusa: la riapre.

La PR deve contenere:

- riepilogo conciso;
- dettagli di implementazione importanti;
- test eseguiti;
- riferimento a ogni issue.

Titolo e descrizione della PR vanno scritti nella lingua di Git del progetto Linear. Linear usa il
titolo della PR come titolo dell'attachment agganciato alla issue: quando la lingua delle issue è
diversa, l'attachment resta nella lingua di Git.

## Non fare il merge

Fermati qui. Il passo successivo è `/2_work-simplify <issue-id...>`: ogni
command della catena indica il proprio passo successivo, fino alla review
(`/3_independent-review` oppure `/4_review-fix-loop`). Il merge
resta all'utente.

In modo `auto` non ti fermi qui: dopo la «Verifica finale» prosegui con «Modo auto».
Il merge resta comunque all'utente.

## Verifica finale

```bash
git -C "<wt-path>" status --short          # deve essere vuoto
git -C "<wt-path>" log --oneline "<default>".."<branch>"
```

In modo manuale, ferma gli eventuali processi in background avviati nel worktree, come indicato in
«Comandi dentro il worktree». In modo `auto` **non fermarli qui**: prosegui nella catena e li
fermerai alla sua conclusione, prima di qualsiasi rimozione fisica del worktree.

In modo `auto` la tabella si stampa solo alla fine di «Modo auto». Alla fine stampa
esclusivamente questa tabella, sostituendo i segnaposto con i valori effettivi, seguita dal
prossimo passo:

```
┌────────────────────────┬──────────────────────────────────────────────────────────┐
│         Campo          │                          Valore                          │
├────────────────────────┼──────────────────────────────────────────────────────────┤
│ Issue Linear           │ <issue-id> — <titolo-issue> (una riga per issue)         │
├────────────────────────┼──────────────────────────────────────────────────────────┤
│ Pull Request           │ [#<numero>](<url>)                                       │
├────────────────────────┼──────────────────────────────────────────────────────────┤
│ Test                   │ <comando> — <esito>                                      │
└────────────────────────┴──────────────────────────────────────────────────────────┘
```

Aggiungi una riga in fondo alla tabella solo per queste anomalie:

- `Stato Linear`: lo stato è rimasto invariato, con il motivo;
- `Requisiti coperti`: non tutti, con `<n>/<tot>` e i requisiti scoperti;
- `Decisioni`: il commento con le decisioni del piano non è stato pubblicato, con il motivo;
- `Branch`: il push non è avvenuto, con il motivo.

Non mettere in tabella worktree, branch pushato, elenco dei commit e magic words. Il prossimo passo
è uno solo: ogni command della catena stampa il proprio passo successivo.

Nell'output scrivila come tabella markdown a due colonne (`| Campo | Valore |`), non con i caratteri
di disegno del riquadro: fuori da un blocco di codice il renderer unisce le righe `│` in un
paragrafo e le manda a capo. Il riquadro sopra indica solo campi e ordine. Con più issue, la cella
«Issue Linear» diventa una riga della tabella per ogni issue, e così la riga «Stato Linear» quando
c'è.

Dopo la tabella scrivi il prossimo passo in un blocco di codice `text` a sé, con gli argomenti
effettivi: solo un blocco di codice ha il pulsante per copiare il comando, una cella della tabella
no.

Prossimo passo:

```text
/2_work-simplify <issue-id...>
```

## Modo auto

Solo con `<mode>` = `auto`. Dopo l'ok al piano l'utente non è più davanti al PC: non fare altre
domande. Da lì in poi segui `~/.pi/agent/prompts/issue-cycle.md`:

- le regole di «Esecuzione senza presidio» e del «Registro»: crea il registro subito dopo l'ok al
  piano, con intestazione `# 2_work-issue auto <review-mode>`; «il ciclo della issue
  corrente» è questa catena;
- prima della review, l'ultimo paragrafo di «Modello di implementazione»;
- dopo la «Verifica finale», nell'ordine, gli step 2b, 2c, 3 o 4 e 5 di «Ciclo per issue», con
  `<review-mode>` come modalità di review e tutti gli issue ID di questo command al posto di
  `<issue-id>`.

Non pubblicare il commento su Linear di `issue-cycle` e non fare mai il merge.

Al termine della catena, anche se interrotta, ferma i processi avviati per il lavoro, come in
«Comandi dentro il worktree». Qui lo step 5 rimuove solo i worktree detached della review, mai
quello di implementazione.

Poi stampa la tabella di «Verifica finale» senza il blocco «Prossimo passo», seguita dalle sezioni
«Cosa fai ora» e «Da sapere» e dalla riga «Dettagli» del «Report finale» di `issue-cycle`,
costruite rileggendo il registro.
