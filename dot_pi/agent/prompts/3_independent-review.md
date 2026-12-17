---
description: "Review avversaria indipendente e read-only dell'implementazione di una o più issue Linear, poi chiede se fixare i finding"
argument-hint: "<issue-id...> model=<modello> verify=<modello> [since=<sha>]"
---

<!-- pi:cmd /3_independent-review $ARGUMENTS -->

Fai eseguire a un subagente una review avversaria indipendente dell'implementazione relativa alle
issue Linear elencate in `$ARGUMENTS` (uno o più ID separati da spazi, più `model=` e `verify=`,
e `since=` per la review mirata).
Poi mostra il report e chiedi se fixare i finding.

Non fare tu la review, nemmeno in una sessione headless (`pi -p`): la fa un subagente che parte
da un contesto pulito, senza la conversazione che lo ha lanciato. La procedura che il subagente
segue è `~/.pi/agent/prompts/subagents/review.md`: tu non devi leggerla.

## Validazione degli argomenti

Risolvi argomenti e modelli con lo script, passandogli ogni token di `$ARGUMENTS` come argomento
separato:

```bash
bun "$HOME/.pi/agent/prompts/script/review-models.mjs" <token...>
```

I token sono:

- gli issue ID, almeno uno, nella forma `<TEAM>-<numero>` (es. `ICH-72`);
- `model=<modello>` e `verify=<modello>`, obbligatori: il modello del reviewer e quello del verify.
  Un modello si scrive `<nome>[-<thinking>]` (es. `sonnet-low`). Il nome può essere abbreviato
  (`opus`, `sonnet`, `fable`, `haiku`, `sol`, `astra`, `gpt-6.2-sol`, `deepseek-flash`) oppure un
  `provider/id` esatto: lo script lo risolve sull'elenco dei modelli che pi ha disponibili. Il
  thinking è uno tra `low`, `medium`, `high`, `xhigh`, `max`; senza thinking vale `high`;
- `since=<sha>`, facoltativo: lo SHA recensito dalla review precedente della stessa PR. Con
  `since=` la review è mirata: legge solo i commit dei fix, `<sha>..HEAD`.

Se lo script esce con errore, mostra il suo messaggio e fermati: dice cosa correggere. Non tentare
di dedurre la issue dal branch corrente o dalla cronologia Git.

Altrimenti stampa un JSON su una riga: `issues` sono gli issue ID, `reviewer` e `verify` dicono
come lanciare i due subagenti, ciascuno con `model`, `thinking` e `label`. `warnings`, se c'è,
dice cosa lo script non ha potuto verificare (l'elenco dei modelli di pi non è disponibile).
`since`, se c'è, è lo SHA della review mirata.

## Worktree di implementazione

Ricava il worktree di implementazione con la stessa regola di `/2_work-issue`
(`git worktree list --porcelain`, branch che termina esattamente con `/<base-name>`, con
`<base-name>` ricavato dagli issue ID): ne ottieni `<wt-path>` e `<branch>`.
`<wt-name>` è l'ultima parte di `<wt-path>`. Se il worktree non esiste, fermati.

Con `since`, esegui `git -C "<wt-path>" fetch origin` e controlla il perimetro della review
mirata: `git -C "<wt-path>" merge-base --is-ancestor <since> "origin/<branch>"` deve uscire con 0,
e `git -C "<wt-path>" rev-parse <since>` deve dare uno SHA diverso da
`git -C "<wt-path>" rev-parse "origin/<branch>"`. Se un controllo fallisce, mostra i due SHA e
fermati: lo SHA non è un commit della PR, oppure dopo quel commit non ci sono fix da recensire.

## Lancio del reviewer

Lancia il tool Agent come dice l'oggetto `reviewer` del JSON: `subagent_type: Reviewer`, con
`model` e `thinking` dell'oggetto e `run_in_background: false`.

Aggiungi al prompt la riga sul verify, dall'oggetto `verify`: «Per il verify usa
`subagent_type: Reviewer` con `model: <model>` e `thinking: <thinking>`».

Lo script rifiuta un verify sullo stesso modello del reviewer.

Nel prompt digli di leggere `~/.pi/agent/prompts/subagents/review.md` e di
seguirlo con gli argomenti `<issue-id...>`. Non creare tu il worktree di review: lo crea il
subagente.

Con `since`, aggiungi al prompt il perimetro della review mirata, come nel «Round di verifica» di
`4_review-fix-loop.md`: «Review mirata: recensisci solo `<since>..HEAD`, i commit dei fix. Per
ogni commit controlla se risolve il suo finding per tutta la classe, se introduce un difetto e se
le righe `Invariant:`, `Paths:`, `Outputs:` e `Protection:` del suo corpo sono vere e complete
nel codice e nei test. Fuori da quel diff leggi solo il codice che serve a questi controlli:
nessuna ricerca di finding nuovi nel resto della PR.» Se nella conversazione hai i finding della
review precedente, passali con il loro commit.

## Dopo il report

Il subagente restituisce il report e lascia il worktree di review `review+<base-name>` e la sua
cartella di appoggio, `$HOME/.pi/agent/tmp/review+<base-name>`. La pulizia è tua.

1. Cerca il worktree `review+<base-name>` con `git worktree list --porcelain`: il suo path è
   `<rev-path>` e la sua riga `HEAD` è lo SHA recensito, che serve in «Fix dei finding». Se il
   worktree non esiste, salta il passo 2.
2. Rimuovi il worktree senza `--force`: leggi e segui
   `~/.pi/agent/prompts/5_remove-worktree.md` (pi espande i template solo dall'editor: non puoi
   invocarlo come slash command) con nome del worktree = `review+<base-name>`. La cartella di
   appoggio sta fuori dal worktree: cancellala dopo la rimozione (solo se creata da questa
   review). Scrivi `rm -rf` come comando a sé, con il percorso per esteso sotto
   `$HOME/.pi/agent/tmp`, senza altre variabili, `~`, glob, cicli o `$(…)`: la permission policy
   di pi lascia passare `rm -r` solo così.

   ```bash
   rm -rf "$HOME/.pi/agent/tmp/review+<base-name>"
   ```
3. Mostra il report. In una sessione headless mostralo senza cambiarlo. Nella sessione dell'utente
   riscrivilo nel formato breve, senza cambiare verdetto, finding ed esiti.

Se la pulizia fallisce o la permission policy la blocca, non raccontare cosa è successo. Nel
formato breve metti i comandi che la completano in «Cosa fai ora»; in una sessione headless
aggiungi una riga con quei comandi sotto il report.

## Formato breve

Resta entro circa 15 righe di testo: la tabella dei finding e i blocchi di codice non contano. In
quest'ordine:

1. Il verdetto in grassetto e una frase con il motivo principale.
2. **Cosa fai ora**: da 1 a 3 azioni numerate, ognuna aperta da un verbo all'imperativo. Metti
   ogni comando da lanciare in un blocco di codice con il tag del linguaggio. Con `APPROVABILE` e
   nessun'altra azione, scrivi due azioni: «Fai il merge della PR» con
   `gh pr merge "<branch>" --merge`, poi, dopo il merge,
   `/5_remove-worktree <wt-name>`. Non anticipare
   la domanda sui fix: se è l'unica azione, ometti «Cosa fai ora».
   Con `BLOCCATO`, scrivi cosa deve fornire l'utente.
3. **Finding**, solo se ce ne sono: una tabella markdown con una riga per finding, ordinata per
   severità. Colonne: `#`, severità, esito (`CONFIRMED` o `PLAUSIBLE`), `file:riga`, problema →
   effetto in una frase, fix in una frase. Apri la severità con la sua pallina: 🔴 `BLOCKER`,
   🟠 `HIGH`, 🟡 `MEDIUM`, 🔵 `LOW`.
4. **Prove**: una riga con i test e i linter eseguiti e il loro esito (es. `rspec 1057/0`,
   `standardrb pulito`), i requisiti soddisfatti `<n>/<tot>` e il numero di candidati confutati.
   Sotto, un requisito per riga, solo quelli non soddisfatti o non verificabili.
5. **Fuori dall'uso normale**, solo se il report ha candidati `UNREALISTIC`: una riga per
   candidato, con `file:riga` e l'innesco che richiede.
6. **Non verificato**: una riga, solo con i limiti che possono cambiare la decisione. Senza
   limiti di questo tipo, ometti la riga.

Non scrivere nel formato breve:

- perimetro, branch, SHA, baseline, elenco dei comandi e dei file letti;
- i candidati `REFUTED` uno per uno e le aree senza anomalie;
- spiegazioni sul perché qualcosa non è un difetto;
- i passi che un altro command fa già: la chiusura del lavoro dopo il merge (note di ripresa, SHA
  nei file di memoria) e la rimozione dei worktree, che `5_remove-worktree` di «Cosa fai ora»
  esegue da solo, e la rigenerazione di file ignorati da Git.

## Fix dei finding

Vale solo nella sessione dell'utente, con almeno un finding e un verdetto diverso da `BLOCCATO`.
In una sessione headless non chiedere e non modificare nulla.

Chiedi solo dopo aver scritto nella risposta il formato breve, con la tabella dei finding: la
domanda non sostituisce il report. Chiedi all'utente se fixare i finding: scrivi la domanda in
chat, con le opzioni numerate, e aspetta la risposta. Nella domanda cita i finding solo con i
numeri della tabella (`#1`, `#2`…), senza descriverli. Le opzioni sono «Fixa tutti i finding»
(raccomandata) e «Non fixare». Al posto di un'opzione l'utente può indicare i numeri dei finding
da fixare. Se rifiuta, fermati.

Se accetta:

- verifica prima `git -C "<wt-path>" rev-parse --abbrev-ref HEAD` e
  `git -C "<wt-path>" status --short`. Se il branch non è `<branch>` o esistono
  modifiche non previste, fermati e segnala senza sovrascriverle;
- poi esegui `git -C "<wt-path>" fetch origin` e
  `git -C "<wt-path>" rev-parse HEAD "origin/<branch>"`: i due SHA devono coincidere con lo
  SHA recensito, letto in «Dopo il report»; se manca, è il commit di «Perimetro analizzato» nel
  report del subagente. Se differiscono (commit locali non pushati, push arrivati dopo la
  review), fermati e mostra i tre SHA: non modificare né pushare. Come riallineare lo decide
  l'utente;
- in pi ogni comando parte in una shell nuova: quando un comando deve girare dentro il worktree
  di implementazione scrivi `cd "<wt-path>" && <comando>` nello stesso comando, come in
  `/2_work-issue` («Comandi dentro il worktree»); per leggere e modificare file usa path assoluti
  sotto `<wt-path>`;
- se un finding scelto chiede una scelta dell'utente, chiedila prima del suo fix, in chat e con le
  opzioni numerate: ogni opzione mostra il suo caso peggiore, cioè l'input o la sequenza di eventi
  in cui fa più danni (per un'opzione che toglie un blocco, il caso che il blocco fermava);
- applica sul worktree di implementazione `<wt-path>` solo i finding scelti, leggendo e seguendo la
  sezione «Fix minimi e chirurgici» di `~/.pi/agent/prompts/4_review-fix-loop.md`,
  **esclusivamente per le regole sui fix, test, commit e push**, compresa «Causa prima del
  fix». Parti dal `file:riga` e dalla direzione di fix del finding per trovare il punto della
  causa, senza rifare la review;
- prima del push rilancia i test e i linter della riga «Prove»; se falliscono, non pushare e
  mostra l'errore;
- se un finding non si risolve con un fix minimo, non improvvisare una soluzione più ampia:
  lascialo aperto e scrivi il motivo in una riga;
- se cercando la causa trovi la prova che un finding non è reale (la riga che lo contraddice, la
  guard che lo gestisce o l'invariante che lo rende impossibile), non fixarlo: scrivi la prova in
  una riga.

Prima di chiudere i fix, ferma gli eventuali processi avviati.
Non cancellare mai il worktree di implementazione.

Chiudi con il numero di finding corretti e pubblicati sulla PR, l'esito di
test e lint e il numero di finding aperti. Se i controlli falliscono, apri con
**Push non eseguito** e mostra l'errore. Se il push fallisce, segnalalo:
un commit locale non è un fix pubblicato.

Se ci sono fix, usa una riga per finding corretto, con il numero originale:

| Finding | Cosa è cambiato | Commit |
| --- | --- | --- |
| #1 | Descrizione della correzione | SHA breve |

Per la colonna Commit segui solo la regola dei link del «Report finale» di
`2_work-simplify.md`: SHA breve collegato al diff su Linear per i fix
pubblicati; senza URL della review o senza push, SHA breve in testo semplice.
Elenca ogni finding aperto con numero originale e motivo, inclusi quelli non
selezionati, e ogni finding scartato perché non reale, con la prova. Non proporre
il passo successivo: merge o altra review restano una scelta dell'utente.
