import type { GithubSelectedAuthor } from '../services/storage/config'

import { IconCheck, IconSearch, IconUserPlus } from '@tabler/icons-react'
import { useMemo, useRef, useState } from 'react'

import { compareGithubAuthors, mergeGithubAuthors, normalizeGithubUsername } from '../services/github/work-item-filters'
import { cx } from '../utils/cx'

type GithubAuthorPickerProps = {
  availableAuthors: GithubSelectedAuthor[]
  currentAuthor: GithubSelectedAuthor | null
  selectedAuthors: GithubSelectedAuthor[]
  onChange: (authors: GithubSelectedAuthor[]) => void | Promise<void>
  commenters?: boolean
}

export function GithubAuthorPicker(props: GithubAuthorPickerProps) {
  const { availableAuthors, currentAuthor, onChange, selectedAuthors, commenters = false } = props
  const dialogRef = useRef<HTMLDialogElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [draftSelectedAuthors, setDraftSelectedAuthors] = useState(selectedAuthors)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const draftSelectedUsernames = useMemo(
    () => new Set(draftSelectedAuthors.map(author => normalizeGithubUsername(author.username))),
    [draftSelectedAuthors],
  )
  const pickerAuthors = useMemo(() => {
    const authors = mergeGithubAuthors(availableAuthors, selectedAuthors, draftSelectedAuthors).filter(
      author => !commenters || !isGithubUsernameEqual(author.username, currentAuthor?.username),
    )

    return authors.sort(
      (left, right) =>
        Number(isGithubUsernameEqual(right.username, currentAuthor?.username)) -
          Number(isGithubUsernameEqual(left.username, currentAuthor?.username)) ||
        Number(draftSelectedUsernames.has(normalizeGithubUsername(right.username))) -
          Number(draftSelectedUsernames.has(normalizeGithubUsername(left.username))) ||
        compareGithubAuthors(left, right),
    )
  }, [
    availableAuthors,
    currentAuthor?.username,
    draftSelectedUsernames,
    selectedAuthors,
    draftSelectedAuthors,
    commenters,
  ])
  const login = normalizeGithubUsername(search).replace(/^@/, '')
  const visibleAuthors = pickerAuthors.filter(author => normalizeGithubUsername(author.username).includes(login))
  const canAdd =
    commenters &&
    /^[\w-]+(?:\[bot\])?$/.test(login) &&
    !isGithubUsernameEqual(login, currentAuthor?.username) &&
    !visibleAuthors.some(author => isGithubUsernameEqual(author.username, login))
  const displayAuthors = useMemo(() => {
    const selectedUsernames = new Set(selectedAuthors.map(author => normalizeGithubUsername(author.username)))
    const additionalAuthors = mergeGithubAuthors(availableAuthors, selectedAuthors).filter(
      author =>
        selectedUsernames.has(normalizeGithubUsername(author.username)) &&
        !isGithubUsernameEqual(author.username, currentAuthor?.username),
    )

    return currentAuthor && !commenters ? [currentAuthor, ...additionalAuthors] : additionalAuthors
  }, [availableAuthors, currentAuthor, selectedAuthors, commenters])
  const selectionChanged =
    selectedAuthors.length !== draftSelectedUsernames.size ||
    selectedAuthors.some(author => !draftSelectedUsernames.has(normalizeGithubUsername(author.username)))

  function openPicker() {
    setDraftSelectedAuthors(selectedAuthors)
    setSearch('')
    dialogRef.current?.showModal()
    searchInputRef.current?.focus()
  }

  function closePicker() {
    dialogRef.current?.close()
  }

  function toggleAuthor(author: GithubSelectedAuthor) {
    if (isGithubUsernameEqual(author.username, currentAuthor?.username)) {
      return
    }

    setDraftSelectedAuthors(currentAuthors => {
      if (currentAuthors.some(currentAuthor => isGithubUsernameEqual(currentAuthor.username, author.username))) {
        return currentAuthors.filter(currentAuthor => !isGithubUsernameEqual(currentAuthor.username, author.username))
      }

      return [...currentAuthors, author].sort(compareGithubAuthors)
    })
  }

  async function saveSelection() {
    setSaving(true)

    try {
      await onChange(
        draftSelectedAuthors
          .filter(author => !isGithubUsernameEqual(author.username, currentAuthor?.username))
          .sort(compareGithubAuthors),
      )
      dialogRef.current?.close()
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {commenters ? (
        <button
          aria-haspopup="dialog"
          aria-label="Choose allowed commenters"
          className="btn btn-outline btn-primary w-full justify-between gap-2"
          type="button"
          onClick={openPicker}>
          <span className="truncate">
            {displayAuthors.length ? displayAuthors.map(author => '@' + author.username).join(', ') : 'Only you'}
          </span>
          <IconUserPlus className="size-4 shrink-0" />
        </button>
      ) : (
        <div className="flex h-8 items-center gap-0">
          {!!displayAuthors.length && (
            <div
              aria-label={`Selected GitHub authors: ${displayAuthors.map(author => author.username).join(', ')}`}
              className="avatar-group -space-x-1">
              {displayAuthors.slice(0, 4).map(author => (
                <GithubAuthorAvatar key={author.username} author={author} className="size-6" />
              ))}
              {displayAuthors.length > 4 && (
                <div className="avatar avatar-placeholder" title={`${displayAuthors.length - 4} more selected authors`}>
                  <div className="bg-base-300 text-base-content/70 size-6 text-[10px] font-semibold">
                    <span>+{displayAuthors.length - 4}</span>
                  </div>
                </div>
              )}
            </div>
          )}
          <button
            aria-haspopup="dialog"
            aria-label="Filter GitHub work items by author"
            className="btn btn-square btn-ghost btn-sm"
            title="Filter by author"
            type="button"
            onClick={openPicker}>
            <IconUserPlus className="size-4" />
          </button>
        </div>
      )}

      <dialog ref={dialogRef} className="modal" aria-label={commenters ? 'Allowed commenters' : 'Filter by author'}>
        <div className="modal-box max-w-md rounded-lg">
          <div className="grid gap-5">
            <div className="grid gap-1">
              <h3 className="text-lg leading-7 font-semibold">
                {commenters ? 'Allowed commenters' : 'Filter by author'}
              </h3>
              <p className="text-base-content/60 text-sm">
                {commenters
                  ? 'Choose who else can run this trigger. Leave everyone unchecked for just you.'
                  : 'Choose which GitHub authors appear on the dashboard.'}
              </p>
            </div>

            <label className="input input-primary w-full">
              <IconSearch aria-hidden="true" className="size-4 opacity-60" />
              <input
                ref={searchInputRef}
                className="grow"
                aria-label="Search GitHub authors"
                placeholder={commenters ? 'Search authors or add a GitHub username' : 'Search authors'}
                type="search"
                value={search}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                  }
                }}
                onChange={event => setSearch(event.currentTarget.value)}
              />
            </label>
            <fieldset
              className="fieldset border-base-content/10 max-h-72 gap-0 overflow-y-auto border-y py-1"
              aria-label="GitHub authors">
              {visibleAuthors.map(author => {
                const isCurrentAuthor = isGithubUsernameEqual(author.username, currentAuthor?.username)

                return (
                  <label
                    key={normalizeGithubUsername(author.username)}
                    className={cx(
                      'label hover:bg-base-200 rounded-box text-base-content w-full gap-3 px-2 py-2',
                      isCurrentAuthor ? 'cursor-default' : 'cursor-pointer',
                    )}
                    title={author.username}>
                    <input
                      aria-label={
                        commenters ? `Allow ${author.username}` : `Show GitHub work items by ${author.username}`
                      }
                      checked={isCurrentAuthor || draftSelectedUsernames.has(normalizeGithubUsername(author.username))}
                      className="checkbox checkbox-primary checkbox-sm"
                      disabled={isCurrentAuthor || saving}
                      type="checkbox"
                      onChange={() => toggleAuthor(author)}
                    />
                    <GithubAuthorAvatar author={author} className="size-8" />
                    <span className="min-w-0 flex-1 truncate text-sm">{author.username}</span>
                    {isCurrentAuthor && <span className="text-base-content/60 text-xs">You</span>}
                  </label>
                )
              })}
              {!visibleAuthors.length && !canAdd && (
                <div className="text-base-content/60 px-2 py-4 text-center text-sm">
                  {availableAuthors.length ? 'No authors match your search.' : 'No authors available yet.'}
                </div>
              )}
              {canAdd && (
                <button
                  type="button"
                  className="btn btn-ghost w-full justify-start"
                  onClick={() => {
                    toggleAuthor({ username: login, avatarUrl: null })
                    setSearch('')
                  }}>
                  <IconUserPlus className="size-4" />
                  <span className="truncate">Add @{login}</span>
                </button>
              )}
            </fieldset>

            <div className="modal-action mt-0">
              <button className="btn btn-ghost" disabled={saving} type="button" onClick={closePicker}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={!selectionChanged || saving}
                type="button"
                onClick={saveSelection}>
                {saving ? <span className="loading loading-spinner loading-sm" /> : <IconCheck className="size-4" />}
                Apply
              </button>
            </div>
          </div>
        </div>

        <div className="modal-backdrop">
          <button type="button" onClick={closePicker}>
            close
          </button>
        </div>
      </dialog>
    </>
  )
}

type GithubAuthorAvatarProps = {
  author: GithubSelectedAuthor
  className: string
}

function GithubAuthorAvatar(props: GithubAuthorAvatarProps) {
  const { author, className } = props
  const initials = author.username.slice(0, 2).toUpperCase()

  return (
    <div
      className={cx('avatar tooltip shrink-0', !author.avatarUrl && 'avatar-placeholder')}
      data-tip={author.username}>
      <div className={cx('bg-base-300 text-base-content/70 rounded-full text-xs font-semibold', className)}>
        {author.avatarUrl ? <img alt={author.username} src={author.avatarUrl} /> : <span>{initials}</span>}
      </div>
    </div>
  )
}

function isGithubUsernameEqual(left: string | undefined, right: string | undefined) {
  return !!left && !!right && normalizeGithubUsername(left) === normalizeGithubUsername(right)
}
