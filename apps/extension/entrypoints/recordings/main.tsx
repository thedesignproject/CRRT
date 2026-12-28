import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { Download, Film, MonitorUp, Pin, Plus, Sparkles } from 'lucide-react'
import { formatRecordingTime, type LocalRecording } from '../../lib/recording'
import { listLocalRecordings, listUnlinkedRecordings, unlinkedRecordingMedia, type UnlinkedRecording } from '../../lib/recording-store'
import { RecordingSignIn, useRecordingAccount, type RecordingAccount } from '../../lib/recording-account'
import { RecordingLibrary, type RecordingPage } from '../../../../shared/record/Library'
import { ownerRecordRequest } from '../../lib/recording-cloud'
import './style.css'

// Older rows were never checked, so their date or length can be missing or odd.
function unlinkedDate({ createdAt }: UnlinkedRecording) {
  const date = new Date(createdAt ?? NaN)
  return Number.isNaN(date.getTime()) ? null : date
}

export function RecordingsApp() {
  const account = useRecordingAccount()
  if (account === undefined) return null
  if (!account) return <RecordingSignIn />
  return <AccountLibrary key={account.revision} account={account} />
}

function AccountLibrary({ account: { ownerId, signal } }: { account: RecordingAccount }) {
  const [recordings, setRecordings] = useState<LocalRecording[]>([])
  const [unlinked, setUnlinked] = useState<UnlinkedRecording[]>([])
  const [attempt, setAttempt] = useState(0)
  const load = useCallback((before?: string) => ownerRecordRequest<RecordingPage>(`recordings${before ? `?before=${encodeURIComponent(before)}` : ''}`, undefined, undefined, ownerId).catch((error: Error) => {
    // No answer from CRRT, as when a sign-in cannot be refreshed: keep trying.
    if (!before && !('status' in error)) window.setTimeout(() => { if (!signal.aborted) setAttempt(attempt + 1) }, 10_000)
    throw error
  }), [ownerId, signal, attempt])
  const [error, setError] = useState('')
  async function openRecorder() {
    setError('')
    try {
      const response = await browser.runtime.sendMessage({ type: 'record:open' })
      if (!response?.ok) throw new Error(response?.error || 'Could not open the recorder. Try again.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not open the recorder. Try again.')
    }
  }
  async function download(item: UnlinkedRecording) {
    setError('')
    try {
      const media = await unlinkedRecordingMedia(item.id)
      signal.throwIfAborted()
      if (!media.length) throw new Error('No video found')
      const day = unlinkedDate(item)?.toISOString().slice(0, 10) ?? 'undated'
      for (const [suffix, blob] of media) {
        const url = URL.createObjectURL(blob)
        try {
          const link = document.createElement('a'); link.href = url; link.download = `crrt-recording-${day}${suffix}.webm`
          link.click()
        } finally { URL.revokeObjectURL(url) }
      }
    } catch { if (!signal.aborted) setError('Could not download this recording. Try again.') }
  }
  useEffect(() => {
    void listUnlinkedRecordings().then((items) => {
      if (!signal.aborted) setUnlinked(items)
    }).catch(() => undefined)
    void listLocalRecordings(ownerId).then((items) => {
      if (!signal.aborted) setRecordings(items)
    }).catch(() => undefined)
  }, [ownerId, signal])
  return <main>
    <aside>
      <div className="brand"><span>🥕</span><strong>CRRT</strong></div>
      <nav><a>Projects</a><a>Carrots</a><a className="active"><Film size={15} />Recordings <em>{recordings.length}</em></a><a>Brain</a></nav>
      <div className="aside-bottom"><a>Settings</a><div className="profile"><span>TO</span><p>Your recordings<small>Private library</small></p></div></div>
    </aside>
    <section className="library">
      <header><div><span className="eyebrow"><Sparkles size={12} /> CRRT Record</span><h1>Recordings</h1><p>Show it once. Your team watches it, your agent reads it.</p></div><button onClick={() => { void openRecorder() }}><Plus size={16} />New recording <kbd>⌥⇧R</kbd></button></header>
      {error && <p role="alert">{error}</p>}
      <RecordingLibrary load={load} href={id => `${import.meta.env.WXT_DASHBOARD_URL.replace(/\/$/, "")}/recording?id=${id}`} remove={id => ownerRecordRequest(`recordings/${id}`, undefined, 'DELETE', ownerId)} />
      {recordings.length > 0 && <><h2>Your local captures</h2><div className="grid">{recordings.map((recording) => <button className="card" key={recording.id} onClick={() => location.assign(new URL(`/record.html?recording=${recording.id}`, browser.runtime.getURL('/private.html')).toString())}><div className="thumbnail actual">{recording.thumbnailDataUrl ? <img src={recording.thumbnailDataUrl} alt="" /> : <MonitorUp size={30} />}<span className="avatar">TO</span><time>{formatRecordingTime(recording.durationMs)}</time>{recording.marks.length > 0 && <i className="mark" />}</div><div className="card-copy"><strong>{recording.title}</strong><p>{recording.authorName} · just now</p><div><span className={`status ${recording.transcriptionStatus === 'failed' ? 'transcript-failed' : 'ready'}`}>{recording.transcriptionStatus === 'processing' ? 'Transcribing' : recording.transcriptionStatus === 'failed' ? 'Transcript failed' : 'Ready'}</span><small><Pin size={11} />{recording.marks.length} marks</small></div></div></button>)}</div></>}
      {unlinked.length > 0 && <section className="unlinked" aria-label="Older recordings">
        <p>{unlinked.length === 1 ? '1 older recording on this computer isn’t' : `${unlinked.length} older recordings on this computer aren’t`} linked to an account.</p>
        <ul>{unlinked.map((item) => {
          const label = `${unlinkedDate(item)?.toLocaleDateString() ?? 'Unknown date'} · ${Number.isFinite(item.durationMs) ? formatRecordingTime(item.durationMs) : 'unknown length'}`
          return <li key={item.id}><span>{label}</span><button aria-label={`Download recording from ${label}`} onClick={() => { void download(item) }}><Download size={14} />Download</button></li>
        })}</ul>
      </section>}
    </section>
  </main>
}

createRoot(document.getElementById('root')!).render(<RecordingsApp />)
