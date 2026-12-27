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
          <p className="arrival-lede">Sell the things you no longer need. Find something good nearby.</p>
          <div className="arrival-actions">
            <Link className="arrival-primary tap" to="/sell">
              <span className="arrival-primary-main">Sell something</span>
            </Link>
            <Link className="arrival-secondary tap" to="/listings">
              Browse items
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
        <Link to="/tutorial">Practice first</Link>
        <Link to="/about">About</Link>
        <Link to="/docs">Help</Link>
      </footer>
    </section>
  )
}
