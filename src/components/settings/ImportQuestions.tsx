/**
 * The questions an import asks: whether to update existing pages, to restore an
 * export's spaces, and to keep an opened folder as the mirror's. Mounted once, in
 * `App`, since an import goes on after the user leaves Settings › Data.
 */

import type React from 'react'

import { AdoptFolderDialog } from '@/components/settings/AdoptFolder'
import { ImportMergeDialog } from '@/components/settings/ImportMergeDialog'
import { ImportVaultDialog } from '@/components/settings/ImportVaultDialog'
import { useImportRunner } from '@/components/settings/useImportRunner'

export function ImportQuestions(): React.ReactElement {
  return (
    <>
      <ImportMergeDialog question={useImportRunner((run) => run.mergeQuestion)} />
      <ImportVaultDialog question={useImportRunner((run) => run.vaultQuestion)} />
      <AdoptFolderDialog question={useImportRunner((run) => run.adoptionQuestion)} />
    </>
  )
}
