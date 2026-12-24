import { Link } from 'react-router-dom'

export function AboutPage() {
  return (
    <section className="stack narrow">
      <p className="kicker">How it works</p>
      <h1>A safer way to buy and sell in person or by mail</h1>
      <ol className="how-list">
        <li>The seller posts an item and shares a BFire link.</li>
        <li>Buyer and seller each lock a refundable deposit with a Lightning invoice.</li>
        <li>They share a meetup spot or shipping details in a private chat.</li>
        <li>The buyer confirms the item arrived. The seller gets paid, and both deposits return.</li>
      </ol>
      <p>
        If the other person never pays their deposit, yours comes back automatically. If something is a little off, either
        person can propose a partial refund: both deposits still come back, and the item price is split by the discount
        you agree on. If you both agree to stop, you can cancel together and everyone gets a full refund. If a trade
        stalls and nobody agrees on a fix, the deposits are donated so neither side can profit by walking away.
      </p>
      <Link className="primary tap" to="/">
        Back home
      </Link>
    </section>
  )
}
