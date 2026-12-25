export function CashAppHint({ className }: { className?: string }) {
  return (
    <p className={className ? `cash-app-hint ${className}` : 'cash-app-hint'}>
      Don’t have a Bitcoin wallet yet? Cash App can pay Lightning invoices straight out of the box.
    </p>
  )
}
