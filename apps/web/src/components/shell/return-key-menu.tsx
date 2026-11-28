"use client"

import { CornerDownLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { RETURN_KEYS, useReturnKey, type ReturnKey } from "@/lib/return-key"

/** What the Return key does in the chat's box; kept in this browser, next to the theme toggle. */
export function ReturnKeyMenu() {
  const [mode, setMode] = useReturnKey()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Return key" data-testid="return-key" />}>
        <CornerDownLeft className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Return key</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={mode} onValueChange={(value) => setMode(value as ReturnKey)}>
            {RETURN_KEYS.map((k) => (
              <DropdownMenuRadioItem key={k.value} value={k.value} closeOnClick data-testid="return-key-option" data-value={k.value}>
                {k.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
