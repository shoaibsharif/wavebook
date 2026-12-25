import { useMemo, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { LockKeyhole } from 'lucide-react'
import {
  allExpenseCategories,
  computeMileageCents,
  expenseInvoiceLabel,
  formatMileageDistance,
  formatMileageRateDecimal,
  formatMileageSummary,
  parseMileageDistanceHundredths,
  parseMileageRateMills,
  parseMoneyCents,
} from '../lib/expense'
import { money } from '../lib/invoice'
import type { Expense, ExpensePricingInput, MileageUnit } from '../lib/types'
import { Modal } from './Account'
import { Checkbox, useTask } from './shared'
import { SelectField, useWorkspace } from './Workspace'

const CUSTOM_CATEGORY = '__custom__'

export function ExpenseModal({ expense, close }: { expense?: Expense; close: () => void }) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const { act, busy, error } = useTask()
  const claimed = !!expense?.invoiceId
  const claimedInvoice = expense?.invoiceId
    ? state.invoices.find((i) => i.id === expense.invoiceId)
    : undefined

  const categories = useMemo(() => allExpenseCategories(state.expenses), [state.expenses])
  const [mode, setMode] = useState<'amount' | 'mileage'>(expense?.mileage ? 'mileage' : 'amount')
  const [date, setDate] = useState(expense?.date ?? today)
  const [vendor, setVendor] = useState(expense?.vendor ?? '')
  const [categoryChoice, setCategoryChoice] = useState(() => {
    if (!expense) return categories[0]
    return categories.includes(expense.category) ? expense.category : CUSTOM_CATEGORY
  })
  const [customCategory, setCustomCategory] = useState(() =>
    expense && !categories.includes(expense.category) ? expense.category : '',
  )
  const [categoryTouched, setCategoryTouched] = useState(!!expense)
  const [amountRaw, setAmountRaw] = useState(() =>
    expense && !expense.mileage ? (expense.amountCents / 100).toFixed(2) : '',
  )
  const [taxRaw, setTaxRaw] = useState(() =>
    expense && !expense.mileage && expense.taxCents > 0 ? (expense.taxCents / 100).toFixed(2) : '',
  )
  const [distanceRaw, setDistanceRaw] = useState(() =>
    expense?.mileage ? formatMileageDistance(expense.mileage.distanceHundredths) : '',
  )
  const initialUnit: MileageUnit = expense?.mileage?.unit ?? state.billing.defaultMileageUnit
  const initialCurrency = expense?.currency ?? state.billing.defaultCurrency
  const [unit, setUnit] = useState<MileageUnit>(initialUnit)
  const [rateRaw, setRateRaw] = useState(() => {
    if (expense?.mileage) return formatMileageRateDecimal(expense.mileage.rateMills)
    const matchesDefault =
      initialUnit === state.billing.defaultMileageUnit && initialCurrency === state.billing.defaultCurrency
    return matchesDefault && state.billing.defaultMileageRateMills != null
      ? formatMileageRateDecimal(state.billing.defaultMileageRateMills)
      : ''
  })
  const [rateTouched, setRateTouched] = useState(!!expense?.mileage)
  const [currency, setCurrency] = useState(initialCurrency)
  const [currencyTouched, setCurrencyTouched] = useState(!!expense)
  const [clientId, setClientId] = useState<string>(expense?.clientId ?? '')
  const [projectId, setProjectId] = useState<string>(expense?.projectId ?? '')
  const [billable, setBillable] = useState(expense?.billable ?? false)
  const [description, setDescription] = useState(expense?.description ?? '')
  const [receiptRef, setReceiptRef] = useState(expense?.receiptRef ?? '')
  const [validationError, setValidationError] = useState('')

  const clientOptions = useMemo(
    () => ({
      '': 'None (business overhead)',
      ...Object.fromEntries(
        state.clients
          .filter((c) => !c.archived || c.id === clientId)
          .map((c) => [c.id, c.archived ? `${c.name} (archived)` : c.name]),
      ),
    }),
    [state.clients, clientId],
  )

  const projectOptions = useMemo(
    () => ({
      '': 'No project',
      ...Object.fromEntries(
        state.projects
          .filter((p) => p.clientId === clientId && (!p.archived || p.id === projectId))
          .map((p) => [p.id, p.archived ? `${p.name} (archived)` : p.name]),
      ),
    }),
    [state.projects, clientId, projectId],
  )

  const categoryOptions = useMemo(
    () => ({
      ...Object.fromEntries(categories.map((c) => [c, c])),
      [CUSTOM_CATEGORY]: 'Custom category…',
    }),
    [categories],
  )

  const parsedDistance = parseMileageDistanceHundredths(distanceRaw)
  const parsedRate = parseMileageRateMills(rateRaw)
  const mileageCents =
    mode === 'mileage' && parsedDistance !== null && parsedRate !== null
      ? computeMileageCents(parsedDistance, parsedRate)
      : null

  function switchMode(next: 'amount' | 'mileage') {
    if (claimed) return
    setMode(next)
    setValidationError('')
    if (!categoryTouched) {
      setCategoryChoice(next === 'mileage' ? 'Mileage' : categories[0])
    }
  }

  function syncDefaultMileageRate(nextUnit: MileageUnit, nextCurrency: string) {
    if (rateTouched) return
    const matchesDefault =
      nextUnit === state.billing.defaultMileageUnit &&
      nextCurrency.trim().toUpperCase() === state.billing.defaultCurrency
    setRateRaw(
      matchesDefault && state.billing.defaultMileageRateMills != null
        ? formatMileageRateDecimal(state.billing.defaultMileageRateMills)
        : '',
    )
  }

  function handleClientChange(nextClientId: string) {
    setClientId(nextClientId)
    setProjectId('')
    if (!nextClientId) {
      setBillable(false)
    }
    if (!currencyTouched) {
      const nextClient = state.clients.find((c) => c.id === nextClientId)
      const nextCurrency = nextClient?.currency ?? state.billing.defaultCurrency
      setCurrency(nextCurrency)
      syncDefaultMileageRate(unit, nextCurrency)
    }
  }

  async function save() {
    setValidationError('')
    const trimmedVendor = vendor.trim()
    if (!trimmedVendor) {
      setValidationError(mode === 'mileage' ? 'Enter a trip or destination.' : 'Enter a vendor name.')
      return
    }
    const resolvedCategory = (categoryChoice === CUSTOM_CATEGORY ? customCategory : categoryChoice).trim()
    if (!resolvedCategory) {
      setValidationError('Choose or enter a category.')
      return
    }
    const cleanCurrency = currency.trim().toUpperCase()
    if (!/^[A-Z]{3}$/.test(cleanCurrency)) {
      setValidationError('Enter a 3-letter ISO currency code (for example USD).')
      return
    }

    if (expense && claimed) {
      await run({
        op: 'updateExpense',
        id: expense.id,
        expectedRevision: expense.revision,
        expense: {
          date,
          vendor: trimmedVendor,
          category: resolvedCategory,
          description,
          receiptRef: receiptRef.trim(),
        },
      })
      close()
      return
    }

    let pricing: ExpensePricingInput
    if (mode === 'mileage') {
      if (parsedDistance === null) {
        setValidationError('Enter a positive distance with up to two decimal places.')
        return
      }
      if (parsedRate === null) {
        setValidationError(
          'Enter a positive mileage rate with up to three decimal places (for example 0.500).',
        )
        return
      }
      const computed = computeMileageCents(parsedDistance, parsedRate)
      if (!Number.isSafeInteger(computed) || computed < 1) {
        setValidationError('Distance and rate must compute to at least one cent.')
        return
      }
      pricing = {
        kind: 'mileage',
        mileage: { distanceHundredths: parsedDistance, unit, rateMills: parsedRate },
      }
    } else {
      const amountCents = parseMoneyCents(amountRaw)
      if (amountCents === null || amountCents < 1) {
        setValidationError('Enter an expense amount greater than zero with up to two decimal places.')
        return
      }
      const taxCents = taxRaw.trim() === '' ? 0 : parseMoneyCents(taxRaw)
      if (taxCents === null || taxCents < 0) {
        setValidationError('Enter a valid tax amount with up to two decimal places, or leave blank.')
        return
      }
      if (taxCents > amountCents) {
        setValidationError('Tax included cannot exceed the total expense amount.')
        return
      }
      pricing = { kind: 'amount', amountCents, taxCents }
    }

    const common = {
      date,
      vendor: trimmedVendor,
      category: resolvedCategory,
      description,
      currency: cleanCurrency,
      clientId: clientId || null,
      projectId: clientId && projectId ? projectId : null,
      billable: clientId ? billable : false,
      receiptRef: receiptRef.trim(),
    }

    if (expense) {
      await run({
        op: 'updateExpense',
        id: expense.id,
        expectedRevision: expense.revision,
        expense: { ...common, pricing },
      })
    } else {
      await run({
        op: 'logExpense',
        expense: { ...common, ...pricing },
      })
    }
    close()
  }

  return (
    <Modal initialFocus="input[name=vendor]" title={expense ? 'Edit expense' : 'New expense'} onClose={close}>
      <form
        className="stack expense-form"
        onSubmit={(e) => {
          e.preventDefault()
          void act(save)
        }}
      >
        {claimed && (
          <div className="summary-box row top">
            <LockKeyhole size={16} style={{ marginTop: 2 }} />
            <span>
              Attached to {expenseInvoiceLabel(claimedInvoice, 'a draft invoice')}. You can update the date,
              vendor, category, description, and receipt reference; billing fields are locked until removed
              from the invoice.
            </span>
          </div>
        )}

        {!claimed && (
          <div className="time-switch expense-mode-switch" role="group" aria-label="Expense type">
            <Button type="button" aria-pressed={mode === 'amount'} onClick={() => switchMode('amount')}>
              Expense
            </Button>
            <Button type="button" aria-pressed={mode === 'mileage'} onClick={() => switchMode('mileage')}>
              Mileage
            </Button>
          </div>
        )}

        <div className="expense-grid">
          <label>
            Date
            <Input className="field" type="date" required value={date} onValueChange={setDate} />
          </label>
          <label>
            {mode === 'mileage' ? 'Trip / Destination' : 'Vendor'}
            <Input
              className="field"
              name="vendor"
              required
              maxLength={200}
              placeholder={mode === 'mileage' ? 'Client onsite visit' : 'Figma, Delta, Office Depot'}
              value={vendor}
              onValueChange={setVendor}
            />
          </label>
        </div>

        <div className="expense-grid">
          <SelectField
            label="Category"
            value={categoryChoice}
            options={categoryOptions}
            onChange={(next) => {
              setCategoryTouched(true)
              setCategoryChoice(next)
            }}
          />
          {categoryChoice === CUSTOM_CATEGORY && (
            <label>
              Custom category
              <Input
                className="field"
                required
                maxLength={100}
                placeholder="e.g. Studio Props"
                value={customCategory}
                onValueChange={setCustomCategory}
              />
            </label>
          )}
        </div>

        {mode === 'amount' ? (
          <div className="expense-money-grid">
            <label>
              Amount (incl. tax)
              <Input
                className="field"
                inputMode="decimal"
                required
                disabled={claimed}
                placeholder="0.00"
                value={amountRaw}
                onValueChange={setAmountRaw}
              />
            </label>
            <label>
              Tax included
              <Input
                className="field"
                inputMode="decimal"
                disabled={claimed}
                placeholder="0.00"
                value={taxRaw}
                onValueChange={setTaxRaw}
              />
            </label>
            <label>
              Currency
              <Input
                className="field"
                required
                pattern="[A-Za-z]{3}"
                maxLength={3}
                disabled={claimed}
                value={currency}
                onValueChange={(v) => {
                  const upper = v.toUpperCase()
                  setCurrencyTouched(true)
                  setCurrency(upper)
                  syncDefaultMileageRate(unit, upper)
                }}
              />
            </label>
          </div>
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            <div className="expense-mileage-grid">
              <label>
                Distance
                <Input
                  className="field"
                  inputMode="decimal"
                  required
                  disabled={claimed}
                  placeholder="0.00"
                  value={distanceRaw}
                  onValueChange={setDistanceRaw}
                />
              </label>
              <SelectField<MileageUnit>
                label="Unit"
                value={unit}
                disabled={claimed}
                options={{ mi: 'Miles (mi)', km: 'Kilometers (km)' }}
                onChange={(next) => {
                  setUnit(next)
                  syncDefaultMileageRate(next, currency)
                }}
              />
              <label>
                Rate ({currency || 'USD'}/{unit})
                <Input
                  className="field"
                  inputMode="decimal"
                  required
                  disabled={claimed}
                  placeholder="e.g. 0.500"
                  value={rateRaw}
                  onValueChange={(v) => {
                    setRateTouched(true)
                    setRateRaw(v)
                  }}
                />
              </label>
              <label>
                Currency
                <Input
                  className="field"
                  required
                  pattern="[A-Za-z]{3}"
                  maxLength={3}
                  disabled={claimed}
                  value={currency}
                  onValueChange={(v) => {
                    const upper = v.toUpperCase()
                    setCurrencyTouched(true)
                    setCurrency(upper)
                    syncDefaultMileageRate(unit, upper)
                  }}
                />
              </label>
            </div>
            <div className="summary-box row between">
              <span className="small">
                {parsedDistance !== null && parsedRate !== null
                  ? formatMileageSummary(
                      { distanceHundredths: parsedDistance, unit, rateMills: parsedRate },
                      /^[A-Z]{3}$/.test(currency) ? currency : state.billing.defaultCurrency,
                    )
                  : 'Enter distance and rate per unit (up to 3 decimals).'}
              </span>
              <strong>
                {mileageCents !== null && mileageCents > 0
                  ? money(
                      mileageCents,
                      /^[A-Z]{3}$/.test(currency) ? currency : state.billing.defaultCurrency,
                    )
                  : '—'}
              </strong>
            </div>
          </div>
        )}

        <div className="expense-grid">
          <SelectField
            label="Client"
            value={clientId}
            disabled={claimed}
            options={clientOptions}
            onChange={handleClientChange}
          />
          <SelectField
            label="Project"
            value={projectId}
            disabled={claimed || !clientId}
            options={projectOptions}
            onChange={setProjectId}
          />
        </div>

        <div>
          <label className={'choice' + (!clientId || claimed ? ' expense-disabled-choice' : '')}>
            <Checkbox checked={billable} disabled={claimed || !clientId} onChange={setBillable} />
            Billable to client
          </label>
          {!clientId && (
            <p className="small" style={{ marginTop: 4 }}>
              Assign a client to mark this expense billable.
            </p>
          )}
        </div>

        <label>
          Description / Note
          <Textarea
            className="field"
            rows={2}
            maxLength={10000}
            placeholder="Optional details for your records or client invoice"
            value={description}
            onValueChange={setDescription}
          />
        </label>

        <label>
          Receipt reference
          <Input
            className="field"
            maxLength={1000}
            placeholder="Receipt #, vendor invoice, or https:// link"
            value={receiptRef}
            onValueChange={setReceiptRef}
          />
        </label>

        {validationError && (
          <p className="warning" role="alert">
            {validationError}
          </p>
        )}
        {error}

        <div className="row between">
          <Button type="button" className="btn" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" className="btn primary" disabled={busy}>
            {expense ? 'Save changes' : 'Save expense'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
