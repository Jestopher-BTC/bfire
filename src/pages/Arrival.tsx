import { Link } from 'react-router-dom'

export function ArrivalPage() {
  return (
    <section className="arrival-page">
      <div className="arrival-hero">
        <div className="arrival-copy">
          <h1 className="arrival-title">
            Pull up{' '}
            <br />
            to the <em>fire.</em>
          </h1>
          <p className="arrival-lede">Zero-server peer-to-peer trading. Mutual deposits keep both sides honest.</p>
          <div className="arrival-actions">
            <Link className="arrival-primary tap" to="/tutorial">
              <span className="arrival-primary-main">Learn how to trade</span>
              <span className="arrival-primary-sub">(in the Wild West of the Internet)</span>
            </Link>
            <Link className="arrival-secondary tap" to="/listings">
              Start trading
            </Link>
          </div>
        </div>
        <figure className="arrival-plate">
          <img
            src="/tutorial/art-arrival-firepit.webp"
            alt="Woodcut of a traveler arriving at a campfire trading post at dusk"
          />
        </figure>
      </div>
      <footer className="arrival-foot">
        <span>NO SERVER · NO CUSTODY · MUTUAL DEPOSITS</span>
        <span className="arrival-foot-site">bfire.org</span>
      </footer>
    </section>
  )
}
