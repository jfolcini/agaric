import type { ReactElement } from 'react'
import { useState } from 'react'

import { DateField } from '@/components/properties/DateField'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SearchInput } from '@/components/ui/search-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Row } from '@/gallery/Row'

export function Fields(): ReactElement {
  const [search, setSearch] = useState('roadmap')
  return (
    <>
      <Row label="text">
        <Input aria-label="Empty" placeholder="Page title" className="w-40" />
        <Input aria-label="Filled" defaultValue="Reading list" className="w-40" />
        <Input
          aria-label="Focus"
          defaultValue="Focus"
          className="w-40"
          data-force="focus focus-visible"
        />
        <Input aria-label="Disabled" defaultValue="Disabled" className="w-40" disabled />
      </Row>
      <Row label="small">
        <Input size="sm" aria-label="Small" placeholder="Value" className="w-40" />
        <SearchInput
          size="sm"
          aria-label="Small, filled"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          wrapperClassName="w-40"
        />
        <Choice value="created" size="sm" />
        <Button size="xs">Add</Button>
      </Row>
      <Row label="invalid">
        <div className="flex w-64 flex-col gap-1.5">
          <Label htmlFor="gallery-invalid">Address</Label>
          <div>
            <Input
              id="gallery-invalid"
              defaultValue="192.168.1"
              aria-invalid
              aria-describedby="gallery-invalid-error"
            />
            <FieldError id="gallery-invalid-error">
              Enter an address such as 192.168.1.20:9443.
            </FieldError>
          </div>
        </div>
      </Row>
      <Row label="search">
        <SearchInput
          aria-label="Search"
          placeholder="Search pages…"
          searchIcon
          value=""
          onChange={() => undefined}
          wrapperClassName="w-56"
        />
        <SearchInput
          aria-label="Search, filled"
          searchIcon
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          wrapperClassName="w-56"
        />
      </Row>
      <Row label="select">
        <Choice value="alphabetical" />
        <Choice value="created" size="sm" />
        <Choice />
        <Choice value="alphabetical" disabled />
      </Row>
      <Row label="date">
        <DateField ariaLabel="Date" value="" onPick={() => undefined} className="w-40" />
        <DateField
          ariaLabel="Date, filled"
          value="2026-11-25"
          onPick={() => undefined}
          className="w-40"
        />
      </Row>
      <Row label="long text">
        <Textarea aria-label="Notes" placeholder="What happened?" className="w-72" />
        <Textarea aria-label="Notes, disabled" defaultValue="Disabled" className="w-72" disabled />
      </Row>
    </>
  )
}

function Choice({
  value,
  ...props
}: {
  value?: string
  size?: 'sm'
  disabled?: boolean
}): ReactElement {
  return (
    <Select {...(value ? { defaultValue: value } : {})}>
      <SelectTrigger aria-label="Sort by" className="w-40" {...props}>
        <SelectValue placeholder="Choose…" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="alphabetical">Alphabetical</SelectItem>
        <SelectItem value="created">Created</SelectItem>
      </SelectContent>
    </Select>
  )
}
