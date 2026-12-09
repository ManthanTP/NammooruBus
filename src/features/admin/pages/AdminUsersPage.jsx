import { useState, useEffect, useMemo } from 'react'
import {
  Users,
  Shield,
  Bus,
  User,
  RefreshCw,
  Edit2,
  Download,
  Ban,
  CheckCircle2,
  X,
  Link2Off,
  Link2,
  KeyRound,
  Unlock,
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/store/authStore'
import { useToastStore } from '@/components/ui/Toast'
import DataTable from '../components/DataTable'
import ConfirmDialog from '../components/ConfirmDialog'

function exportUsersCsv(rows) {
  if (!rows || rows.length === 0) return
  const headers = [
    'ID',
    'Email',
    'Full Name',
    'Phone',
    'Role',
    'Status',
    'Assigned Bus',
    'Created At',
    'Last Sign In',
  ]
  const esc = (v) => {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.id,
        r.email || '',
        r.full_name || '',
        r.phone || '',
        r.role || 'passenger',
        r.blocked ? 'Blocked' : 'Active',
        r.bus_reg_no || '',
        r.created_at || '',
        r.last_sign_in_at || '',
      ]
        .map(esc)
        .join(',')
    ),
  ].join('\n')

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', `nammooru_users_${Date.now()}.csv`)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export default function AdminUsersPage() {
  const [users, setUsers] = useState([])
  const [buses, setBuses] = useState([])
  const [keyLocks, setKeyLocks] = useState([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState('all') // 'all' | 'passenger' | 'driver' | 'admin' | 'locks'
  const [searchQuery, setSearchQuery] = useState('')

  // Detail Drawer
  const [selectedUser, setSelectedUser] = useState(null)

  // Role Edit Modal + Confirmation
  const [modalOpen, setModalOpen] = useState(false)
  const [editingUser, setEditingUser] = useState(null)
  const [selectedRole, setSelectedRole] = useState('passenger')
  const [selectedBusId, setSelectedBusId] = useState('')
  const [saving, setSaving] = useState(false)

  // Confirm Dialogs
  const [confirmState, setConfirmState] = useState({
    isOpen: false,
    title: '',
    message: '',
    variant: 'primary',
    onConfirm: null,
  })

  const { user: currentUser } = useAuthStore()
  const { addToast } = useToastStore()

  const fetchUsers = async () => {
    setLoading(true)
    try {
      const [{ data: busList }, rpcRes, locksRes] = await Promise.all([
        supabase.from('buses').select('*, routes(code, name_en)').order('reg_no'),
        supabase.rpc('admin_list_users', {
          p_role: null,
          p_search: null,
          p_limit: 500,
          p_offset: 0,
        }),
        supabase.rpc('admin_list_key_locks'),
      ])

      setBuses(busList || [])
      if (!locksRes?.error && Array.isArray(locksRes?.data)) {
        setKeyLocks(locksRes.data)
      }

      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        setUsers(rpcRes.data)
      } else {
        // Fallback if migration 002 hasn't been executed yet
        const [{ data: profs, error: profErr }, { data: driversData }] = await Promise.all([
          supabase.from('profiles').select('*').order('created_at', { ascending: false }),
          supabase.from('drivers').select('*, bus:buses(*)'),
        ])
        if (profErr) throw profErr

        const driverMap = {}
        ;(driversData || []).forEach((d) => {
          driverMap[d.profile_id] = d
        })
        setUsers(
          (profs || []).map((p) => ({
            ...p,
            email: p.email || null,
            driver_id: driverMap[p.id]?.id || null,
            bus_id: driverMap[p.id]?.bus_id || null,
            bus_reg_no: driverMap[p.id]?.bus?.reg_no || null,
            blocked: Boolean(p.blocked),
          }))
        )
      }
    } catch (err) {
      addToast({ message: `Failed to load users: ${err.message}`, type: 'error' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchUsers()
  }, [])

  const handleClearKeyLock = async (lockRow) => {
    try {
      const { error } = await supabase.rpc('admin_clear_key_lock', {
        p_identifier: lockRow.identifier,
        p_kind: lockRow.kind,
      })
      if (error) throw error
      addToast({ message: `Cleared ${lockRow.kind} key lock`, type: 'success' })
      await fetchUsers()
    } catch (err) {
      addToast({ message: `Failed to clear lock: ${err.message}`, type: 'error' })
    }
  }

  const counts = useMemo(() => {
    const c = { all: users.length, passenger: 0, driver: 0, admin: 0, locks: 0 }
    users.forEach((u) => {
      if (u.role === 'driver') c.driver++
      else if (u.role === 'admin') c.admin++
      else c.passenger++
    })
    c.locks = keyLocks.filter((l) => l.is_locked).length
    return c
  }, [users, keyLocks])

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return users.filter((u) => {
      if (activeTab !== 'all' && (u.role || 'passenger') !== activeTab) return false
      if (!q) return true
      return (
        u.full_name?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.bus_reg_no?.toLowerCase().includes(q) ||
        u.phone?.toLowerCase().includes(q) ||
        u.id?.toLowerCase().includes(q)
      )
    })
  }, [users, activeTab, searchQuery])

  const handleOpenEdit = (u, e) => {
    if (e) e.stopPropagation()
    setEditingUser(u)
    setSelectedRole(u.role || 'passenger')
    setSelectedBusId(u.bus_id || '')
    setModalOpen(true)
  }

  const executeSaveRole = async () => {
    if (!editingUser) return
    setSaving(true)
    try {
      const { error } = await supabase.rpc('admin_update_user_role', {
        p_user_id: editingUser.id,
        p_role: selectedRole,
        p_bus_id: selectedRole === 'driver' ? (selectedBusId || null) : null,
      })

      if (error) {
        // Fallback if RPC not yet applied
        const { error: pErr } = await supabase
          .from('profiles')
          .update({ role: selectedRole })
          .eq('id', editingUser.id)
        if (pErr) throw pErr

        if (selectedRole === 'driver') {
          const { data: ex } = await supabase
            .from('drivers')
            .select('id')
            .eq('profile_id', editingUser.id)
            .maybeSingle()
          if (ex) {
            await supabase.from('drivers').update({ bus_id: selectedBusId || null }).eq('id', ex.id)
          } else {
            await supabase.from('drivers').insert({ profile_id: editingUser.id, bus_id: selectedBusId || null })
          }
        }
      }

      addToast({
        message: `Updated role for ${editingUser.full_name || editingUser.email || 'user'} to ${selectedRole}`,
        type: 'success',
      })
      setModalOpen(false)
      setConfirmState((prev) => ({ ...prev, isOpen: false }))
      await fetchUsers()
    } catch (err) {
      addToast({ message: `Error updating role: ${err.message}`, type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const handleRequestRoleChange = (e) => {
    e.preventDefault()
    if (!editingUser) return

    if (editingUser.id === currentUser?.id && selectedRole !== 'admin') {
      addToast({
        message: 'You cannot revoke your own administrator privileges.',
        type: 'error',
      })
      return
    }

    setConfirmState({
      isOpen: true,
      title: 'Confirm Role Change',
      message: `Change role for ${editingUser.full_name || editingUser.email || editingUser.id} to "${selectedRole}"? This action is recorded in the audit log.`,
      variant: selectedRole === 'admin' ? 'danger' : 'primary',
      onConfirm: executeSaveRole,
    })
  }

  const handleToggleBlock = (targetUser, e) => {
    if (e) e.stopPropagation()
    if (targetUser.id === currentUser?.id) {
      addToast({ message: 'You cannot block your own account.', type: 'error' })
      return
    }
    const nextBlocked = !targetUser.blocked
    setConfirmState({
      isOpen: true,
      title: nextBlocked ? 'Block User' : 'Unblock User',
      message: `${nextBlocked ? 'Block' : 'Unblock'} ${targetUser.full_name || targetUser.email || 'this user'}? ${nextBlocked ? 'They will be signed out and prevented from accessing the app.' : ''}`,
      variant: nextBlocked ? 'danger' : 'primary',
      onConfirm: async () => {
        try {
          const { error } = await supabase.rpc('admin_set_user_blocked', {
            p_user_id: targetUser.id,
            p_blocked: nextBlocked,
          })
          if (error) throw error
          addToast({
            message: `${nextBlocked ? 'Blocked' : 'Unblocked'} user successfully`,
            type: 'success',
          })
          setConfirmState((prev) => ({ ...prev, isOpen: false }))
          await fetchUsers()
          if (selectedUser?.id === targetUser.id) {
            setSelectedUser((prev) => (prev ? { ...prev, blocked: nextBlocked } : null))
          }
        } catch (err) {
          addToast({ message: `Failed to update status: ${err.message}`, type: 'error' })
        }
      },
    })
  }

  const handleAssignDriverBus = async (driverProfileId, busId) => {
    try {
      const { error } = await supabase.rpc('admin_assign_driver_bus', {
        p_profile_id: driverProfileId,
        p_bus_id: busId || null,
      })
      if (error) throw error
      addToast({
        message: busId ? 'Driver bus linked successfully' : 'Driver bus unlinked',
        type: 'success',
      })
      await fetchUsers()
      setSelectedUser((prev) => {
        if (!prev) return null
        const matched = buses.find((b) => b.id === busId)
        return {
          ...prev,
          bus_id: busId || null,
          bus_reg_no: matched?.reg_no || null,
        }
      })
    } catch (err) {
      addToast({ message: `Bus update failed: ${err.message}`, type: 'error' })
    }
  }

  const getRoleBadge = (role) => {
    switch (role) {
      case 'admin':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300 border border-amber-500/30">
            <Shield className="w-3 h-3" />
            <span>Admin</span>
          </span>
        )
      case 'driver':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cobalt-tint text-cobalt border border-cobalt/30">
            <Bus className="w-3 h-3" />
            <span>Driver</span>
          </span>
        )
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-line text-text-secondary">
            <User className="w-3 h-3" />
            <span>Passenger</span>
          </span>
        )
    }
  }

  const formatShortDate = (iso) => {
    if (!iso) return 'Never'
    return new Date(iso).toLocaleDateString()
  }

  const columns = [
    {
      key: 'full_name',
      label: 'User',
      sortable: true,
      render: (val, row) => (
        <div
          onClick={() => setSelectedUser(row)}
          className="cursor-pointer"
        >
          <div className="flex items-center gap-1.5">
            <span className="font-bold text-ink hover:text-cobalt">{val || 'Unnamed User'}</span>
            {row.id === currentUser?.id && (
              <span className="text-[10px] bg-cobalt text-white px-1.5 py-0.5 rounded font-bold">You</span>
            )}
          </div>
          <span className="block text-[11px] text-text-secondary">
            {row.email || row.id}
          </span>
          {row.phone && (
            <span className="block text-[10px] font-mono text-muted">{row.phone}</span>
          )}
        </div>
      ),
    },
    {
      key: 'role',
      label: 'Role',
      sortable: true,
      render: (val) => getRoleBadge(val),
    },
    {
      key: 'bus_reg_no',
      label: 'Linked Bus',
      sortable: true,
      render: (val, row) =>
        row.role === 'driver' ? (
          <span className="font-mono text-xs font-bold text-ink">
            {val || <span className="text-text-secondary font-normal italic">Unassigned</span>}
          </span>
        ) : (
          <span className="text-text-secondary">—</span>
        ),
    },
    {
      key: 'created_at',
      label: 'Joined / Last Sign In',
      sortable: true,
      render: (val, row) => (
        <div className="text-[11px] font-mono">
          <span className="block text-ink">{formatShortDate(val)}</span>
          <span className="block text-text-secondary">{formatShortDate(row.last_sign_in_at)}</span>
        </div>
      ),
    },
    {
      key: 'blocked',
      label: 'Status',
      sortable: true,
      render: (val) =>
        val ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-danger/15 text-danger">
            <Ban className="w-3 h-3" />
            <span>Blocked</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-success/15 text-success">
            <CheckCircle2 className="w-3 h-3" />
            <span>Active</span>
          </span>
        ),
    },
    {
      key: 'actions',
      label: 'Actions',
      sortable: false,
      render: (_, row) => (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => handleOpenEdit(row, e)}
            className="flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-cobalt hover:bg-cobalt-tint rounded-input transition cursor-pointer"
          >
            <Edit2 className="w-3 h-3" />
            <span>Role</span>
          </button>
          <button
            type="button"
            onClick={(e) => handleToggleBlock(row, e)}
            disabled={row.id === currentUser?.id}
            className={`px-2 py-1 text-[11px] font-bold rounded-input transition cursor-pointer disabled:opacity-40 ${
              row.blocked
                ? 'text-success hover:bg-success/10'
                : 'text-danger hover:bg-danger/10'
            }`}
          >
            {row.blocked ? 'Unblock' : 'Block'}
          </button>
        </div>
      ),
    },
  ]

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-ink font-heading flex items-center gap-2">
            <Users className="w-5 h-5 text-cobalt" />
            Users &amp; Access Control
          </h2>
          <p className="text-xs text-text-secondary mt-0.5">
            Separate management for passengers, drivers, and administrators. Click any user row for details.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => {
              exportUsersCsv(filteredUsers)
              addToast({ message: 'Exported users CSV with Role column', type: 'success' })
            }}
            disabled={filteredUsers.length === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 disabled:opacity-50 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={fetchUsers}
            className="p-2 border border-line bg-surface hover:bg-page rounded-input text-text-secondary hover:text-ink transition cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Role Tabs with Counts */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {[
            { key: 'all', label: 'All', count: counts.all },
            { key: 'passenger', label: 'Passengers', count: counts.passenger },
            { key: 'driver', label: 'Drivers', count: counts.driver },
            { key: 'admin', label: 'Admins', count: counts.admin },
            { key: 'locks', label: 'Key Locks', count: counts.locks },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`px-3.5 py-1.5 rounded-pill text-xs font-bold border flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === tab.key
                  ? 'bg-cobalt text-white border-cobalt shadow-soft'
                  : 'bg-surface border-line text-text-secondary hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-black/15">
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search name, email, or bus number..."
          className="h-9 px-3 bg-surface border border-line rounded-input text-xs text-ink w-full sm:w-64 focus:outline-none focus:border-cobalt"
        />
      </div>

      {/* Table */}
      {activeTab === 'locks' ? (
        <div className="bg-surface rounded-[20px] border border-line overflow-hidden">
          <div className="p-4 border-b border-line flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-extrabold text-ink">
              <KeyRound className="w-4 h-4 text-cobalt" />
              <span>Admin &amp; Driver Key Lockout Entries ({keyLocks.length})</span>
            </div>
          </div>
          {keyLocks.length === 0 ? (
            <p className="p-6 text-center text-xs text-text-secondary">No locked or failed key attempts recorded.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-line bg-surface-2 text-text-secondary uppercase text-[10px]">
                    <th className="p-3">Kind</th>
                    <th className="p-3">Identifier</th>
                    <th className="p-3">Strikes</th>
                    <th className="p-3">Locked Until</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {keyLocks.map((lockRow) => (
                    <tr key={`${lockRow.kind}_${lockRow.identifier}`}>
                      <td className="p-3 font-bold uppercase">{lockRow.kind}</td>
                      <td className="p-3 font-mono text-[11px]">{lockRow.identifier}</td>
                      <td className="p-3 font-mono">{lockRow.strike_level}</td>
                      <td className="p-3 font-mono text-[11px]">
                        {lockRow.locked_until ? new Date(lockRow.locked_until).toLocaleString() : '—'}
                      </td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            lockRow.is_locked ? 'bg-danger/15 text-danger' : 'bg-line text-text-secondary'
                          }`}
                        >
                          {lockRow.is_locked ? 'Locked' : 'Expired / Watching'}
                        </span>
                      </td>
                      <td className="p-3">
                        <button
                          type="button"
                          onClick={() => handleClearKeyLock(lockRow)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-input bg-cobalt-tint text-cobalt font-bold hover:opacity-90 cursor-pointer"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          <span>Clear Lock</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={filteredUsers}
          pageSize={15}
          emptyMessage="No user accounts match this filter."
        />
      )}

      {/* User Detail Drawer */}
      {selectedUser && (
        <div className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex justify-end">
          <div className="w-full max-w-md bg-surface h-full border-l border-line shadow-2xl p-6 overflow-y-auto space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <div>
                <h3 className="text-base font-extrabold text-ink font-heading">
                  {selectedUser.full_name || 'User Profile'}
                </h3>
                <p className="text-xs text-text-secondary">{selectedUser.email || selectedUser.id}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                className="p-1.5 rounded-full hover:bg-page text-text-secondary cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 bg-page rounded-input border border-line">
                <span className="text-[10px] uppercase font-bold text-text-secondary block">Role</span>
                <div className="mt-1">{getRoleBadge(selectedUser.role)}</div>
              </div>
              <div className="p-3 bg-page rounded-input border border-line">
                <span className="text-[10px] uppercase font-bold text-text-secondary block">Status</span>
                <span className={`font-bold mt-1 block ${selectedUser.blocked ? 'text-danger' : 'text-success'}`}>
                  {selectedUser.blocked ? 'Blocked' : 'Active'}
                </span>
              </div>
              <div className="p-3 bg-page rounded-input border border-line">
                <span className="text-[10px] uppercase font-bold text-text-secondary block">Phone</span>
                <span className="font-mono font-bold text-ink mt-1 block">
                  {selectedUser.phone || 'Not provided'}
                </span>
              </div>
              <div className="p-3 bg-page rounded-input border border-line">
                <span className="text-[10px] uppercase font-bold text-text-secondary block">Joined</span>
                <span className="font-mono text-ink mt-1 block">{formatShortDate(selectedUser.created_at)}</span>
              </div>
              <div className="p-3 bg-page rounded-input border border-line">
                <span className="text-[10px] uppercase font-bold text-text-secondary block">Last Sign In</span>
                <span className="font-mono text-ink mt-1 block">{formatShortDate(selectedUser.last_sign_in_at)}</span>
              </div>
              <div className="p-3 bg-page rounded-input border border-line">
                <span className="text-[10px] uppercase font-bold text-text-secondary block">Saved / Complaints</span>
                <span className="font-mono font-bold text-ink mt-1 block">
                  {selectedUser.saved_trips_count ?? 0} saved • {selectedUser.complaints_count ?? 0} issues
                </span>
              </div>
            </div>

            {selectedUser.role === 'driver' && (
              <div className="p-4 bg-surface-2 rounded-card border border-line space-y-3">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-ink font-heading flex items-center gap-1.5">
                  <Bus className="w-4 h-4 text-cobalt" />
                  <span>Driver Operations Summary</span>
                </h4>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[10px] text-text-secondary block">Trips Completed</span>
                    <span className="font-bold text-ink">{selectedUser.trips_count ?? 0}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-text-secondary block">Last Trip</span>
                    <span className="font-mono text-ink">{formatShortDate(selectedUser.last_trip_at)}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-text-secondary block">Delays Logged</span>
                    <span className="font-bold text-[#7A4D00] dark:text-amber-300">{selectedUser.delay_count ?? 0}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-text-secondary block">Breakdowns</span>
                    <span className="font-bold text-danger">{selectedUser.breakdown_count ?? 0}</span>
                  </div>
                </div>

                {/* Unlink / Relink Bus */}
                <div className="pt-2 border-t border-line space-y-2">
                  <label className="block text-xs font-bold text-ink">
                    Linked Bus: <span className="font-mono">{selectedUser.bus_reg_no || 'None'}</span>
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={selectedUser.bus_id || ''}
                      onChange={(e) => handleAssignDriverBus(selectedUser.id, e.target.value)}
                      className="flex-1 h-9 px-2.5 bg-surface border border-line rounded-input text-xs font-mono font-bold text-ink"
                    >
                      <option value="">-- Unlinked --</option>
                      {buses.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.reg_no} {b.routes?.code ? `(Rt ${b.routes.code})` : ''}
                        </option>
                      ))}
                    </select>
                    {selectedUser.bus_id ? (
                      <button
                        type="button"
                        onClick={() => handleAssignDriverBus(selectedUser.id, null)}
                        className="px-2.5 py-1.5 rounded-input bg-danger/10 text-danger text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Link2Off className="w-3.5 h-3.5" />
                        <span>Unlink</span>
                      </button>
                    ) : (
                      <span className="px-2.5 py-1.5 rounded-input bg-page text-text-secondary text-xs flex items-center gap-1">
                        <Link2 className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="flex gap-2 pt-2 border-t border-line">
              <button
                type="button"
                onClick={() => handleOpenEdit(selectedUser)}
                className="flex-1 py-2.5 rounded-input bg-cobalt text-white text-xs font-bold cursor-pointer"
              >
                Change Role
              </button>
              <button
                type="button"
                disabled={selectedUser.id === currentUser?.id}
                onClick={() => handleToggleBlock(selectedUser)}
                className="flex-1 py-2.5 rounded-input border border-line text-xs font-bold text-danger hover:bg-danger/10 disabled:opacity-40 cursor-pointer"
              >
                {selectedUser.blocked ? 'Unblock User' : 'Block User'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Role Change Modal */}
      {modalOpen && editingUser && (
        <div className="fixed inset-0 z-50 bg-ink/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-surface rounded-card border border-line shadow-float p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <h3 className="text-sm font-extrabold text-ink font-heading">
                Change Role: {editingUser.full_name || editingUser.email || 'User'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-text-secondary hover:text-ink text-sm font-bold p-1"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleRequestRoleChange} className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-bold text-ink">Select User Privilege Level:</label>

                {['passenger', 'driver', 'admin'].map((rKey) => (
                  <label
                    key={rKey}
                    className={`p-3 rounded-input border flex items-center gap-3 cursor-pointer transition ${
                      selectedRole === rKey ? 'border-cobalt bg-cobalt-tint/30' : 'border-line hover:bg-page'
                    }`}
                  >
                    <input
                      type="radio"
                      name="role"
                      value={rKey}
                      checked={selectedRole === rKey}
                      onChange={() => setSelectedRole(rKey)}
                      className="text-cobalt focus:ring-cobalt"
                    />
                    <div>
                      <span className="text-xs font-bold text-ink block capitalize">{rKey}</span>
                    </div>
                  </label>
                ))}
              </div>

              {selectedRole === 'driver' && (
                <div className="pt-2 border-t border-line space-y-1.5 animate-fadeIn">
                  <label className="block text-xs font-bold text-ink">Assigned Vehicle (Bus):</label>
                  <select
                    value={selectedBusId}
                    onChange={(e) => setSelectedBusId(e.target.value)}
                    className="w-full px-3 py-2 bg-page border border-line rounded-input text-xs font-mono font-bold text-ink focus:outline-none focus:border-cobalt"
                  >
                    <option value="">(No bus assigned / Clear)</option>
                    {buses.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.reg_no}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-line">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 border border-line rounded-input text-xs font-bold text-ink hover:bg-page transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 transition disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Apply Role'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmState.isOpen}
        title={confirmState.title}
        message={confirmState.message}
        variant={confirmState.variant}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  )
}
