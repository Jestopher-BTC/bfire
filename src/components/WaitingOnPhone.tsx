export function WaitingOnPhone({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <p className="waiting-on-phone" role="status" data-waiting-on-phone="true">
      Still waiting on the other phone
    </p>
  )
}
