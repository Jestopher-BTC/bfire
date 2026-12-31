import { useState } from 'react'
import { setV03Trades, v03TradesOn } from '../../lib/v03Trades'
import { SettingRow } from '../SettingRow'

export function V03SwitchSetting() {
  const [on, setOn] = useState(v03TradesOn)
  return (
    <SettingRow id="v03-trades" title="v0.3 trades" value={on ? 'On' : 'Off'}>
      <p className="muted">
        Off by default. Turn this on to test v0.3 offers. Open v0.2 trades stay on v0.2.
        Use the same wallet on one device at a time.
      </p>
      <div className="role-switch" role="group" aria-label="v0.3 trades">
        <button type="button" className={!on ? 'chip on tap' : 'chip tap'} onClick={() => { setV03Trades(false); setOn(false) }}>Off</button>
        <button type="button" className={on ? 'chip on tap' : 'chip tap'} onClick={() => { setV03Trades(true); setOn(true) }}>On</button>
      </div>
    </SettingRow>
  )
}
