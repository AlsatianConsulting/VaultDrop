import { useEffect, useRef, useState } from 'react'
import './App.css'

type UploadSession = {
  id: string
  containerName: string | null
  containerPath: string | null
  passwordHint: string
  createdAt: string
  state: 'open' | 'closed'
  stage: 'idle' | 'creating' | 'mounting' | 'importing' | 'cleaning' | 'closing' | 'error'
  mounted: boolean
  sizeBytes: number | null
  progressPercent: number
  processedFiles: number
  totalFiles: number
  bytesProcessed: number
  bytesTotal: number
  currentFileName: string | null
  lastError: string | null
}

type ContainerRecord = {
  name: string
  createdAt: string
  sizeBytes: number | null
  passwordHint?: string
}

type Config = {
  ap: {
    ssid: string
  }
}

type AdminConfig = {
  ap: {
    ssid: string
    encryption: 'wpa2-psk' | 'open'
    passphrase: string
    channel: number
    powerDbm: number
    macMode: 'disabled' | 'whitelist' | 'blacklist'
    macList: string[]
    bssidMode: 'hardware' | 'specific' | 'random-per-boot'
    specificBssid: string
  }
  storage: {
    containersDir: string
  }
  users: {
    downloadPassword: string
    adminPassword: string
  }
}

type AdminFile = {
  name: string
  sizeBytes: number
  modifiedAt: string
  passwordHint: string
}

type BootstrapPayload = {
  config: Config
  status: {
    freeBytes: number
    totalBytes: number
    containerCount: number
    activeUploadSessions: number
  }
  security: {
    onboardingRequired: boolean
  }
  uploadSessions: UploadSession[]
}

const DEFAULT_SSID = 'VaultDrop'
const DEFAULT_WIFI_PASSPHRASE = 'changeme12345'
const DEFAULT_ADMIN_PASSWORD = 'admin'

function formatBytes(value: number | null | undefined) {
  if (!value) {
    return '--'
  }

  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let index = 0

  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }

  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`
}

function App() {
  const [payload, setPayload] = useState<BootstrapPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [uploadPassword, setUploadPassword] = useState('')
  const [passwordHint, setPasswordHint] = useState('')
  const [sizeOverrideMb, setSizeOverrideMb] = useState('')
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadMessage, setUploadMessage] = useState<string | null>(null)
  const [uploadBusy, setUploadBusy] = useState(false)
  const [closingSession, setClosingSession] = useState(false)
  const [downloadPassword, setDownloadPassword] = useState('')
  const [downloadUnlocked, setDownloadUnlocked] = useState(false)
  const [downloadToken, setDownloadToken] = useState<string | null>(null)
  const [downloadContainers, setDownloadContainers] = useState<ContainerRecord[]>([])
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null)
  const [selectedDownloadNames, setSelectedDownloadNames] = useState<string[]>([])
  const [detailsByName, setDetailsByName] = useState<Record<string, ContainerRecord>>({})
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [adminOpen, setAdminOpen] = useState(false)
  const [adminPassword, setAdminPassword] = useState('')
  const [adminToken, setAdminToken] = useState<string | null>(null)
  const [adminConfig, setAdminConfig] = useState<AdminConfig | null>(null)
  const [adminFiles, setAdminFiles] = useState<AdminFile[]>([])
  const [adminSelectedFiles, setAdminSelectedFiles] = useState<string[]>([])
  const [adminMessage, setAdminMessage] = useState<string | null>(null)
  const [adminApplying, setAdminApplying] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const activeSession = payload?.uploadSessions.find((session) => session.state === 'open') ?? null
  const serverUploadProgress = activeSession?.progressPercent ?? 0
  const onboardingRequired = payload?.security.onboardingRequired ?? false

  useEffect(() => {
    if (!activeSession || (!uploadBusy && !closingSession)) {
      return
    }

    const intervalId = window.setInterval(async () => {
      const response = await fetch(`/api/upload/sessions/${activeSession.id}`)
      const data = (await response.json()) as { ok: boolean; session?: UploadSession }

      if (!response.ok || !data.session) {
        return
      }

      setPayload((current) => {
        if (!current) {
          return current
        }

        return {
          ...current,
          uploadSessions: current.uploadSessions.map((session) =>
            session.id === data.session!.id ? data.session! : session,
          ),
        }
      })
    }, 700)

    return () => window.clearInterval(intervalId)
  }, [activeSession, uploadBusy, closingSession])

  async function refreshBootstrap() {
    setLoading(true)

    try {
      const response = await fetch('/api/bootstrap')
      const data = (await response.json()) as BootstrapPayload
      setPayload(data)
    } catch (error) {
      console.error(error)
      setUploadMessage('Failed to load appliance state.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refreshBootstrap()
  }, [])

  useEffect(() => {
    if (onboardingRequired) {
      setAdminOpen(true)
    }
  }, [onboardingRequired])

  async function createSession() {
    const response = await fetch('/api/upload/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        password: uploadPassword,
        passwordHint,
      }),
    })

    const data = (await response.json()) as { ok: boolean; message?: string }

    if (!response.ok) {
      throw new Error(data.message ?? 'Failed to create upload session.')
    }

    await refreshBootstrap()
  }

  async function handleUpload() {
    if (!selectedFiles.length) {
      setUploadMessage('Choose one or more files first.')
      return
    }

    if (!activeSession && !uploadPassword) {
      setUploadMessage('Set a container password before creating the upload session.')
      return
    }

    setUploadBusy(true)
    setUploadMessage(null)
    setUploadProgress(0)

    try {
      if (!activeSession) {
        await createSession()
      }

      const bootstrapResponse = await fetch('/api/bootstrap')
      const bootstrapData = (await bootstrapResponse.json()) as BootstrapPayload
      const session = bootstrapData.uploadSessions.find((item) => item.state === 'open')

      if (!session) {
        throw new Error('Upload session was not created.')
      }

      await new Promise<void>((resolve, reject) => {
        const formData = new FormData()
        if (sizeOverrideMb) {
          formData.append('sizeOverrideBytes', String(Number(sizeOverrideMb) * 1024 * 1024))
        }
        selectedFiles.forEach((file) => formData.append('files', file))

        const request = new XMLHttpRequest()
        request.open('POST', `/api/upload/sessions/${session.id}/files`)

        request.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            setUploadProgress(Math.round((event.loaded / event.total) * 100))
          }
        }

        request.onload = () => {
          if (request.status >= 200 && request.status < 300) {
            resolve()
            return
          }

          try {
            const parsed = JSON.parse(request.responseText) as { message?: string }
            reject(new Error(parsed.message ?? 'Upload failed.'))
          } catch {
            reject(new Error('Upload failed.'))
          }
        }

        request.onerror = () => reject(new Error('Upload failed.'))
        request.send(formData)
      })

      setSelectedFiles([])
      setSizeOverrideMb('')
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
      await refreshBootstrap()
      setUploadMessage('Files were added to the active container.')
    } catch (error) {
      setUploadMessage(error instanceof Error ? error.message : 'Upload failed.')
    } finally {
      setUploadBusy(false)
    }
  }

  async function handleCloseSession() {
    if (!activeSession) {
      return
    }

    setClosingSession(true)
    setUploadMessage(null)

    try {
      const response = await fetch(`/api/upload/sessions/${activeSession.id}/close`, {
        method: 'POST',
      })
      const data = (await response.json()) as { message?: string }

      if (!response.ok) {
        throw new Error(data.message ?? 'Failed to close upload session.')
      }

      await refreshBootstrap()
      setUploadPassword('')
      setPasswordHint('')
      setUploadMessage('Container closed.')
    } catch (error) {
      setUploadMessage(error instanceof Error ? error.message : 'Failed to close upload session.')
    } finally {
      setClosingSession(false)
    }
  }

  async function refreshDownloadContainers(token = downloadToken) {
    if (!token) {
      return
    }

    const response = await fetch('/api/download/containers', {
      headers: {
        'x-download-token': token,
      },
    })
    const data = (await response.json()) as {
      ok: boolean
      message?: string
      containers?: ContainerRecord[]
    }

    if (!response.ok) {
      throw new Error(data.message ?? 'Failed to load containers.')
    }

    setDownloadContainers(data.containers ?? [])
  }

  async function handleDownloadUnlock() {
    setDownloadMessage(null)

    try {
      const response = await fetch('/api/download/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          password: downloadPassword,
        }),
      })
      const data = (await response.json()) as { ok: boolean; token?: string; message?: string }

      if (!response.ok || !data.token) {
        throw new Error(data.message ?? 'Invalid download password.')
      }

      setDownloadToken(data.token)
      setDownloadUnlocked(true)
      await refreshDownloadContainers(data.token)
    } catch (error) {
      setDownloadUnlocked(false)
      setDownloadToken(null)
      setDownloadContainers([])
      setDownloadMessage(error instanceof Error ? error.message : 'Failed to unlock download view.')
    }
  }

  async function loadContainerDetail(name: string) {
    if (!downloadToken || detailsByName[name]) {
      return
    }

    const response = await fetch(`/api/download/containers/${encodeURIComponent(name)}`, {
      headers: {
        'x-download-token': downloadToken,
      },
    })
    const data = (await response.json()) as { ok: boolean; message?: string; container?: ContainerRecord }

    if (!response.ok || !data.container) {
      throw new Error(data.message ?? 'Failed to load container detail.')
    }

    setDetailsByName((current) => ({
      ...current,
      [name]: data.container!,
    }))
  }

  async function handleDownloadFile(name: string) {
    if (!downloadToken) {
      return
    }

    const response = await fetch(`/api/download/containers/${encodeURIComponent(name)}/file`, {
      headers: {
        'x-download-token': downloadToken,
      },
    })

    if (!response.ok) {
      const data = (await response.json()) as { message?: string }
      setDownloadMessage(data.message ?? 'Download failed.')
      return
    }

    const blob = await response.blob()
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    window.URL.revokeObjectURL(url)
  }

  async function handleDownloadSelected() {
    if (!downloadToken || !selectedDownloadNames.length) {
      return
    }

    setDownloadBusy(true)
    setDownloadMessage(null)

    try {
      const names = [...selectedDownloadNames]

      for (const name of names) {
        await handleDownloadFile(name)
      }

      setDownloadMessage(`Downloaded ${names.length} container(s).`)
    } finally {
      setDownloadBusy(false)
    }
  }

  async function handleDeleteSelected(names = selectedDownloadNames) {
    if (!downloadToken || !names.length) {
      return
    }

    setDownloadBusy(true)

    const response = await fetch('/api/download/containers', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'x-download-token': downloadToken,
      },
      body: JSON.stringify({
        names,
      }),
    })
    const data = (await response.json()) as { ok: boolean; message?: string }

    if (!response.ok) {
      setDownloadMessage(data.message ?? 'Delete failed.')
      setDownloadBusy(false)
      return
    }

    setSelectedDownloadNames([])
    setDetailsByName({})
    setDownloadMessage('Selected containers were securely deleted.')
    await refreshDownloadContainers(downloadToken)
    await refreshBootstrap()
    setDownloadBusy(false)
  }

  function toggleSelectedDownload(name: string) {
    setSelectedDownloadNames((current) =>
      current.includes(name) ? current.filter((item) => item !== name) : [...current, name],
    )
  }

  async function refreshAdminState(token = adminToken) {
    if (!token) {
      return
    }

    const [configResponse, filesResponse] = await Promise.all([
      fetch('/api/admin/config', {
        headers: {
          'x-admin-token': token,
        },
      }),
      fetch('/api/admin/files', {
        headers: {
          'x-admin-token': token,
        },
      }),
    ])

    const configData = (await configResponse.json()) as { ok: boolean; message?: string; config?: AdminConfig }
    const filesData = (await filesResponse.json()) as { ok: boolean; message?: string; files?: AdminFile[] }

    if (!configResponse.ok) {
      throw new Error(configData.message ?? 'Failed to load admin config.')
    }

    if (!filesResponse.ok) {
      throw new Error(filesData.message ?? 'Failed to load admin files.')
    }

    setAdminConfig(configData.config ?? null)
    setAdminFiles(filesData.files ?? [])
  }

  async function handleAdminLogin() {
    setAdminMessage(null)

    try {
      const response = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          password: adminPassword,
        }),
      })
      const data = (await response.json()) as {
        ok: boolean
        token?: string
        message?: string
        onboardingRequired?: boolean
      }

      if (!response.ok || !data.token) {
        throw new Error(data.message ?? 'Invalid admin password.')
      }

      setAdminToken(data.token)
      if (data.onboardingRequired) {
        setAdminMessage('Initial setup required: change admin password, SSID, and Wi-Fi password.')
      }
      await refreshAdminState(data.token)
    } catch (error) {
      setAdminToken(null)
      setAdminConfig(null)
      setAdminFiles([])
      setAdminMessage(error instanceof Error ? error.message : 'Admin login failed.')
    }
  }

  function updateAdminConfig(nextConfig: AdminConfig) {
    setAdminConfig(nextConfig)
  }

  async function handleAdminSave() {
    if (!adminToken || !adminConfig) {
      return
    }

    setAdminMessage(null)

    if (onboardingRequired) {
      const missing: string[] = []

      if (!adminConfig.users.adminPassword.trim() || adminConfig.users.adminPassword === DEFAULT_ADMIN_PASSWORD) {
        missing.push('admin password')
      }

      if (adminConfig.ap.ssid.trim() === DEFAULT_SSID) {
        missing.push('SSID')
      }

      if (
        adminConfig.ap.encryption !== 'wpa2-psk' ||
        !adminConfig.ap.passphrase.trim() ||
        adminConfig.ap.passphrase === DEFAULT_WIFI_PASSPHRASE
      ) {
        missing.push('Wi-Fi password')
      }

      if (missing.length) {
        setAdminMessage(`Initial setup required. Update: ${missing.join(', ')}.`)
        return
      }
    }

    const response = await fetch('/api/admin/config', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-token': adminToken,
      },
      body: JSON.stringify(adminConfig),
    })
    const data = (await response.json()) as { ok: boolean; message?: string }

    if (!response.ok) {
      setAdminMessage(data.message ?? 'Failed to save admin config.')
      return
    }

    setAdminMessage('Admin settings saved.')
    await refreshBootstrap()
    await refreshAdminState(adminToken)
  }

  async function handleRandomizeBssid() {
    if (!adminToken || !adminConfig) {
      return
    }

    const response = await fetch('/api/admin/bssid/randomize', {
      method: 'POST',
      headers: {
        'x-admin-token': adminToken,
      },
    })
    const data = (await response.json()) as { ok: boolean; message?: string; bssid?: string }

    if (!response.ok || !data.bssid) {
      setAdminMessage(data.message ?? 'Failed to randomize BSSID.')
      return
    }

    updateAdminConfig({
      ...adminConfig,
      ap: {
        ...adminConfig.ap,
        bssidMode: 'specific',
        specificBssid: data.bssid,
      },
    })
    setAdminMessage(`Runtime BSSID randomized to ${data.bssid}.`)
  }

  async function handleAdminDeleteFiles() {
    if (!adminToken || !adminSelectedFiles.length) {
      return
    }

    const response = await fetch('/api/admin/files', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-token': adminToken,
      },
      body: JSON.stringify({
        names: adminSelectedFiles,
      }),
    })
    const data = (await response.json()) as { ok: boolean; message?: string }

    if (!response.ok) {
      setAdminMessage(data.message ?? 'Failed to delete selected files.')
      return
    }

    setAdminSelectedFiles([])
    setAdminMessage('Selected files were securely deleted.')
    await refreshAdminState(adminToken)
    await refreshBootstrap()
  }

  function toggleAdminFileSelection(name: string) {
    setAdminSelectedFiles((current) =>
      current.includes(name) ? current.filter((item) => item !== name) : [...current, name],
    )
  }

  async function waitForApiRecovery(timeoutMs = 60000) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        const health = await fetch('/api/health', { method: 'GET' })
        if (health.ok) {
          return true
        }
      } catch {
        // Device services may be restarting.
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    return false
  }

  async function handleAdminApply() {
    if (!adminToken) {
      return
    }

    setAdminApplying(true)
    setAdminMessage(null)

    try {
      let responseOk = false
      try {
        const response = await fetch('/api/admin/apply', {
          method: 'POST',
          headers: {
            'x-admin-token': adminToken,
          },
        })
        let data: { ok?: boolean; message?: string } | null = null
        try {
          data = (await response.json()) as { ok?: boolean; message?: string }
        } catch {
          data = null
        }

        if (!response.ok) {
          throw new Error(data?.message ?? 'Failed to apply system configuration.')
        }
        responseOk = true
      } catch {
        // Applying config may restart services before HTTP response completes.
      }

      const recovered = await waitForApiRecovery()
      if (!responseOk && !recovered) {
        throw new Error('Apply triggered, but the API did not come back in time.')
      }

      setAdminMessage('System configuration applied. Device services restarted successfully.')
      await refreshBootstrap()
      await refreshAdminState(adminToken)
    } catch (error) {
      setAdminMessage(error instanceof Error ? error.message : 'Failed to apply system configuration.')
    } finally {
      setAdminApplying(false)
    }
  }

  const freeGb = payload ? (payload.status.freeBytes / 1024 ** 3).toFixed(2) : '--'
  const totalGb = payload ? (payload.status.totalBytes / 1024 ** 3).toFixed(2) : '--'

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Offline Secure Exchange</p>
          <h1>VaultDrop</h1>
        </div>
        <button className="icon-button" aria-label="Admin console" onClick={() => setAdminOpen((current) => !current)}>
          <span>⚙</span>
        </button>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">Access Point Status</p>
          <h2>{payload?.config.ap.ssid ?? 'Loading appliance...'}</h2>
          <p>
            {freeGb} GB free of {totalGb} GB total in the current container store.
          </p>
        </div>
        <div className="status-grid">
          <article>
            <span>Containers</span>
            <strong>{payload?.status.containerCount ?? '--'}</strong>
          </article>
          <article>
            <span>Open Uploads</span>
            <strong>{payload?.status.activeUploadSessions ?? '--'}</strong>
          </article>
        </div>
      </section>
      {onboardingRequired && (
        <p className="feedback onboarding-warning">
          Initial setup required. Open Admin Console and change the admin password, SSID, and Wi-Fi password.
        </p>
      )}

      <section className="card-grid">
        <article className="panel upload">
          <p className="eyebrow">Upload</p>
          <h3>Create a VeraCrypt container</h3>
          <p>
            Available free space: <strong>{formatBytes(payload?.status.freeBytes)}</strong>. Containers use AES and SHA-512.
          </p>
          <div className="form-grid">
            <label>
              <span>Password</span>
              <input
                type="password"
                value={uploadPassword}
                onChange={(event) => setUploadPassword(event.target.value)}
                disabled={Boolean(activeSession)}
                placeholder="Container password"
              />
            </label>
            <label>
              <span>Password Hint</span>
              <input
                type="text"
                value={passwordHint}
                onChange={(event) => setPasswordHint(event.target.value)}
                disabled={Boolean(activeSession)}
                placeholder="Visible after a container is selected"
              />
            </label>
            <label>
              <span>Size Override (MB)</span>
              <input
                type="number"
                min="1"
                value={sizeOverrideMb}
                onChange={(event) => setSizeOverrideMb(event.target.value)}
                placeholder="Auto-size by default"
              />
            </label>
            <label className="file-picker">
              <span>Choose Files to Upload</span>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={(event) => setSelectedFiles(Array.from(event.target.files ?? []))}
              />
            </label>
          </div>
          <div className="inline-stats">
            <span>Selected: {selectedFiles.length} files</span>
            <span>Total: {formatBytes(selectedFiles.reduce((sum, file) => sum + file.size, 0))}</span>
            <span>Session: {activeSession?.containerName ?? 'New container pending'}</span>
          </div>
          <div className="action-row">
            <button className="primary-button" disabled={uploadBusy || loading} onClick={() => void handleUpload()}>
              {uploadBusy ? 'Uploading...' : activeSession ? 'Upload Into Active Container' : 'Create and Upload'}
            </button>
            <button
              className="secondary-button"
              disabled={!activeSession || uploadBusy || closingSession}
              onClick={() => void handleCloseSession()}
            >
              {closingSession ? 'Closing...' : 'Close Container'}
            </button>
          </div>
          <div className="progress-meters">
            <div>
              <div className="progress-label">
                <span>Transfer to appliance</span>
                <strong>{uploadProgress}%</strong>
              </div>
              <div className="progress-shell" aria-hidden={!uploadBusy && uploadProgress === 0}>
                <div className="progress-bar" style={{ width: `${uploadProgress}%` }} />
              </div>
            </div>
            <div>
              <div className="progress-label">
                <span>Container write</span>
                <strong>{serverUploadProgress}%</strong>
              </div>
              <div className="progress-shell" aria-hidden={!activeSession}>
                <div className="progress-bar secondary" style={{ width: `${serverUploadProgress}%` }} />
              </div>
            </div>
          </div>
          {uploadMessage && <p className="feedback">{uploadMessage}</p>}
          {activeSession && (
            <div className="session-note">
              <span>
                {activeSession.stage} {activeSession.currentFileName ? `· ${activeSession.currentFileName}` : ''}
              </span>
              <span>
                {activeSession.processedFiles}/{activeSession.totalFiles || selectedFiles.length || 0} files ·{' '}
                {formatBytes(activeSession.bytesProcessed)}/{formatBytes(activeSession.bytesTotal)}
              </span>
            </div>
          )}
          {activeSession?.lastError && <p className="feedback">{activeSession.lastError}</p>}
        </article>

        <article className="panel download">
          <p className="eyebrow">Download</p>
          <h3>List encrypted containers</h3>
          <p>Enter the shared download password to reveal `.hc` files. Hints appear only after selecting a container.</p>
          <div className="download-gate">
            <input
              type="password"
              value={downloadPassword}
              onChange={(event) => setDownloadPassword(event.target.value)}
              placeholder="Download password"
            />
            <button className="secondary-button" onClick={() => void handleDownloadUnlock()}>
              Unlock
            </button>
          </div>
          {downloadUnlocked && (
            <div className="action-row">
              <button
                className="primary-button"
                disabled={!selectedDownloadNames.length || downloadBusy}
                onClick={() => void handleDownloadSelected()}
              >
                {downloadBusy ? 'Working...' : 'Download Selected'}
              </button>
              <button
                className="secondary-button"
                disabled={!selectedDownloadNames.length || downloadBusy}
                onClick={() => void handleDeleteSelected()}
              >
                Secure Delete Selected
              </button>
            </div>
          )}
          <div className="container-preview">
            {!downloadUnlocked && <p className="muted">Container list is locked.</p>}
            {downloadUnlocked &&
              downloadContainers.map((container) => (
                <details key={container.name} className="container-details">
                  <summary onClick={() => void loadContainerDetail(container.name)}>
                    <span className="container-title">
                      <input
                        type="checkbox"
                        checked={selectedDownloadNames.includes(container.name)}
                        onChange={() => toggleSelectedDownload(container.name)}
                        onClick={(event) => event.stopPropagation()}
                      />
                      {container.name}
                    </span>
                    <span>{formatBytes(container.sizeBytes)}</span>
                  </summary>
                  <div className="container-row">
                    <span>{detailsByName[container.name]?.passwordHint || 'Select to reveal password hint.'}</span>
                    <div className="actions">
                      <button
                        aria-label={`Download ${container.name}`}
                        disabled={downloadBusy}
                        onClick={() => void handleDownloadFile(container.name)}
                      >
                        ↓
                      </button>
                      <button
                        className="danger"
                        aria-label={`Delete ${container.name}`}
                        disabled={downloadBusy}
                        onClick={() => void handleDeleteSelected([container.name])}
                      >
                        🗑
                      </button>
                    </div>
                  </div>
                  <p className="detail-meta">{container.createdAt ? new Date(container.createdAt).toLocaleString() : ''}</p>
                </details>
              ))}
            {downloadUnlocked && !downloadContainers.length && <p className="muted">No containers yet.</p>}
            {downloadMessage && <p className="feedback">{downloadMessage}</p>}
          </div>
        </article>
      </section>

      {adminOpen && (
        <section className="admin-preview">
          <div className="section-heading">
            <p className="eyebrow">Admin Console</p>
            <h3>AP, storage, and access control</h3>
          </div>
          {onboardingRequired && (
            <p className="feedback onboarding-warning">
              First login setup is required before normal use. Save a new admin password, SSID, and Wi-Fi password.
            </p>
          )}
          {!adminToken && (
            <div className="download-gate">
              <input
                type="password"
                value={adminPassword}
                onChange={(event) => setAdminPassword(event.target.value)}
                placeholder="Admin password"
              />
              <button className="secondary-button" onClick={() => void handleAdminLogin()}>
                Unlock Admin
              </button>
            </div>
          )}
          {adminConfig && (
            <>
              <div className="settings-grid">
                <article className="settings-card">
                  <h4>AP Options</h4>
                  <div className="form-grid">
                    <label>
                      <span>Name</span>
                      <input
                        type="text"
                        value={adminConfig.ap.ssid}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: { ...adminConfig.ap, ssid: event.target.value },
                          })
                        }
                      />
                    </label>
                    <label>
                      <span>Encryption</span>
                      <select
                        value={adminConfig.ap.encryption}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: {
                              ...adminConfig.ap,
                              encryption: event.target.value as AdminConfig['ap']['encryption'],
                            },
                          })
                        }
                      >
                        <option value="wpa2-psk">WPA2-PSK</option>
                        <option value="open">Open</option>
                      </select>
                    </label>
                    <label>
                      <span>AP Password</span>
                      <input
                        type="text"
                        value={adminConfig.ap.passphrase}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: { ...adminConfig.ap, passphrase: event.target.value },
                          })
                        }
                      />
                    </label>
                    <label>
                      <span>Channel</span>
                      <input
                        type="number"
                        value={adminConfig.ap.channel}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: { ...adminConfig.ap, channel: Number(event.target.value) },
                          })
                        }
                      />
                    </label>
                    <label>
                      <span>Power (dBm)</span>
                      <input
                        type="number"
                        value={adminConfig.ap.powerDbm}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: { ...adminConfig.ap, powerDbm: Number(event.target.value) },
                          })
                        }
                      />
                    </label>
                    <label>
                      <span>MAC Filter</span>
                      <select
                        value={adminConfig.ap.macMode}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: {
                              ...adminConfig.ap,
                              macMode: event.target.value as AdminConfig['ap']['macMode'],
                            },
                          })
                        }
                      >
                        <option value="disabled">Disabled</option>
                        <option value="whitelist">Whitelist</option>
                        <option value="blacklist">Blacklist</option>
                      </select>
                    </label>
                    <label className="full-span">
                      <span>MAC List</span>
                      <textarea
                        value={adminConfig.ap.macList.join('\n')}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: {
                              ...adminConfig.ap,
                              macList: event.target.value
                                .split('\n')
                                .map((line) => line.trim())
                                .filter(Boolean),
                            },
                          })
                        }
                      />
                    </label>
                    <label>
                      <span>BSSID Mode</span>
                      <select
                        value={adminConfig.ap.bssidMode}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: {
                              ...adminConfig.ap,
                              bssidMode: event.target.value as AdminConfig['ap']['bssidMode'],
                            },
                          })
                        }
                      >
                        <option value="hardware">Hardware</option>
                        <option value="specific">Specific</option>
                        <option value="random-per-boot">Random Per Boot</option>
                      </select>
                    </label>
                    <label>
                      <span>Specific BSSID</span>
                      <input
                        type="text"
                        value={adminConfig.ap.specificBssid}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            ap: { ...adminConfig.ap, specificBssid: event.target.value },
                          })
                        }
                      />
                    </label>
                  </div>
                  <div className="action-row">
                    <button className="secondary-button" onClick={() => void handleRandomizeBssid()}>
                      Randomize Now
                    </button>
                  </div>
                </article>

                <article className="settings-card">
                  <h4>Files</h4>
                  <div className="form-grid single-column">
                    <label className="full-span">
                      <span>Container Folder</span>
                      <input
                        type="text"
                        value={adminConfig.storage.containersDir}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            storage: { containersDir: event.target.value },
                          })
                        }
                      />
                    </label>
                  </div>
                  <div className="container-preview admin-file-list">
                    {adminFiles.map((file) => (
                      <label key={file.name} className="admin-file-row">
                        <span className="container-title">
                          <input
                            type="checkbox"
                            checked={adminSelectedFiles.includes(file.name)}
                            onChange={() => toggleAdminFileSelection(file.name)}
                          />
                          {file.name}
                        </span>
                        <span>{formatBytes(file.sizeBytes)}</span>
                      </label>
                    ))}
                  </div>
                  <div className="action-row">
                    <button
                      className="secondary-button"
                      disabled={!adminSelectedFiles.length}
                      onClick={() => void handleAdminDeleteFiles()}
                    >
                      Delete Selected
                    </button>
                  </div>
                </article>

                <article className="settings-card">
                  <h4>Users</h4>
                  <div className="form-grid single-column">
                    <label>
                      <span>Download Access Password</span>
                      <input
                        type="text"
                        value={adminConfig.users.downloadPassword}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            users: { ...adminConfig.users, downloadPassword: event.target.value },
                          })
                        }
                      />
                      <small className="field-note">Leave blank to keep the current download password.</small>
                    </label>
                    <label>
                      <span>Admin Password</span>
                      <input
                        type="text"
                        value={adminConfig.users.adminPassword}
                        onChange={(event) =>
                          updateAdminConfig({
                            ...adminConfig,
                            users: { ...adminConfig.users, adminPassword: event.target.value },
                          })
                        }
                      />
                      <small className="field-note">Leave blank to keep the current admin password.</small>
                    </label>
                  </div>
                </article>
              </div>
              <div className="action-row">
                <button className="primary-button" onClick={() => void handleAdminSave()}>
                  Save Admin Settings
                </button>
                <button className="secondary-button" disabled={adminApplying} onClick={() => void handleAdminApply()}>
                  {adminApplying ? 'Applying...' : 'Apply To Device'}
                </button>
              </div>
            </>
          )}
          {adminMessage && <p className="feedback">{adminMessage}</p>}
        </section>
      )}
    </main>
  )
}

export default App
