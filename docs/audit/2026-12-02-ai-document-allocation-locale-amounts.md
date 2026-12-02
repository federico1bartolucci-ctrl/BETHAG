# Audit — importi localizzati nelle acquisizioni AI dei riparti

Date: 2026-12-02

## Difetto riprodotto

Nel ramo `confirmDocumentAI()` di `src/main.tsx`, l'acquisizione AI di un riparto usava:

```js
Number(String(value).replace(/[^0-9,.-]/g, "").replace(",", "."))
```

Per un importo italiano valido `1.234,56`, il testo normalizzato diventava `1.234.56`, quindi `Number()` restituiva `NaN`. Il fallback trasformava poi l'importo della riga in `0` e il totale in `null`, senza aggiungere un errore di validazione. Il riparto poteva essere salvato come proposta AI `Da verificare` con valori economici mancanti o azzerati.

La stessa conversione con `Number()` veniva ripetuta nel generatore di proposte AI in `src/AccountingPage.tsx`, che quindi non riusciva a recuperare il valore originale localizzato.

La regressione riproduce il comportamento precedente e verifica la lettura di importi italiani e statunitensi.

## Correzione

- Estendere il parser condiviso `src/lib/invoiceAmount.mjs` con `parseInvoiceAmountStrict()`, che distingue un valore valido pari a zero da un campo vuoto o da OCR malformato.
- Mantenere `parseInvoiceAmount()` compatibile con i chiamanti esistenti: continua a restituire zero per input non validi.
- Usare il parser rigoroso nell'acquisizione AI dei riparti, sia per il totale sia per gli importi delle singole unità.
- Registrare nei `validation_errors` gli importi totali non riconosciuti e gli importi di riga non vuoti ma malformati, invece di convertirli silenziosamente in zero.
- Conservare il valore zero per una quota di riga realmente assente, così il generatore Accounting può calcolarla proporzionalmente dai millesimi; un testo non vuoto ma malformato resta invece un errore.
- Usare lo stesso parser nel generatore Accounting, conservando il calcolo proporzionale per gli importi di riga realmente assenti e rifiutando i valori non vuoti ma malformati.

## Regressione runtime

Esteso `scripts/test-invoice-amount-validation.mjs`, già presente una sola volta nella catena `npm test`.

Copertura:
- `1.234,56`, `€ 1.234,56`, `1,234.56`;
- zero esplicito distinto da stringa vuota;
- rifiuto di OCR malformato;
- riproduzione del precedente `NaN -> 0`;
- wiring del parser rigoroso in `confirmDocumentAI()`;
- wiring del parser rigoroso in `buildAIAllocationProposal()`;
- registrazione del test esattamente una volta in `npm test`.

## Dipendenze e sicurezza

- Branch isolato basato sul current main `2f5a69e11c9ce346542a2a75d195ab294e62e11f`.
- Nessuna modifica SQL o alle migrazioni canoniche.
- Nessun accesso o scrittura QA/Production, Supabase reale, Storage o R2.
- Nessuna modifica a secrets o configurazioni.
- Nessun merge, deploy, reset o dispatch manuale.
- Richiesta certificazione Build/npm test e PostgreSQL bootstrap sullo SHA esatto prima della chiusura.
