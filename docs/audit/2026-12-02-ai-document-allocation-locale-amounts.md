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

- Introdurre `src/lib/parseBethagAmount.mjs` come parser numerico condiviso, con esito rigoroso e fallback esplicito; supporta separatori italiani/statunitensi, raggruppamenti ripetuti, spazi di migliaia, simboli/codici valuta, segno meno Unicode e parentesi negative.
- Delegare `src/lib/invoiceAmount.mjs` al parser condiviso e mantenere `parseInvoiceAmount()` compatibile con i chiamanti esistenti: continua a restituire zero per input non validi e rifiuta importi monetari con precisione inferiore al centesimo.
- Sostituire il parser duplicato in `src/lib/bethagBackend.ts` con il parser condiviso, mantenendo il fallback backend a zero.
- Usare il parser rigoroso nell'acquisizione AI dei riparti, sia per il totale sia per gli importi delle singole unità, e nella conferma delle fatture AI: la vecchia sostituzione del solo separatore produceva `NaN` anche per totali italiani validi.
- Registrare nei `validation_errors` gli importi totali non riconosciuti e gli importi di riga non vuoti ma malformati, invece di convertirli silenziosamente in zero.
- Conservare il valore zero per una quota di riga realmente assente, così il generatore Accounting può calcolarla proporzionalmente dai millesimi; un testo non vuoto ma malformato resta invece un errore.
- Usare il parser monetario rigoroso nel generatore Accounting per importi totali e quote; usare il parser numerico generale per millesimi e totale millesimi, rifiutando valori non vuoti ma malformati.
- Riconoscere gli alias `expense_amount`, `expenseAmount`, `amount` e `totalAmount` nel generatore Accounting.
- Conservare il calcolo proporzionale per gli importi di riga realmente assenti, rifiutando invece i valori non vuoti ma malformati.

## Regressione runtime

Esteso `scripts/test-invoice-amount-validation.mjs`, già presente una sola volta nella catena `npm test`.

Copertura:
- `1.234,56`, `€ 1.234,56`, `1,234.56`, raggruppamenti ripetuti e spazi di migliaia;
- segno meno Unicode e parentesi negative;
- zero esplicito distinto da stringa vuota e precisione sub-centesimale rifiutata per importi monetari;
- rifiuto di OCR malformato;
- riproduzione del precedente `NaN -> 0`;
- wiring del parser rigoroso in `confirmDocumentAI()` per riparti e fatture;
- wiring del parser rigoroso in `buildAIAllocationProposal()`;
- uso del parser condiviso nel backend, senza una seconda implementazione;
- registrazione del test esattamente una volta in `npm test`.

## Dipendenze e sicurezza

- Branch isolato basato sul current main `2f5a69e11c9ce346542a2a75d195ab294e62e11f`.
- Nessuna modifica SQL o alle migrazioni canoniche.
- Nessun accesso o scrittura QA/Production, Supabase reale, Storage o R2.
- Nessuna modifica a secrets o configurazioni.
- Nessun merge, deploy, reset o dispatch manuale.
- Richiesta certificazione Build/npm test e PostgreSQL bootstrap sullo SHA esatto prima della chiusura.
