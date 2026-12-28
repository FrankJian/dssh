import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Icon } from "./Icon";
import {useAnchoredLayer} from "./useAnchoredLayer";

export interface SelectMenuOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectMenuProps {
  ariaLabel: string;
  /** Compact text for the closed trigger. Search and tooltip keep the full label. */
  triggerLabel?: string;
  className?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  options: readonly SelectMenuOption[];
  searchable?: boolean;
  /** Select immediately with arrows even while closed, retaining trigger focus. */
  selectOnArrowKeys?: boolean;
  searchPlaceholder?: string;
  value: string;
}

function normalizeSearchText(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s\-_/,.'"]+/g, "");
}

/**
 * Returns the match tier used by the searchable menu:
 * 0 = contiguous substring, 1 = ordered but non-contiguous characters,
 * null = no match.
 */
function fuzzyMatchTier(query: string, option: SelectMenuOption): number | null {
  const needle = normalizeSearchText(query);
  if (!needle) {
    return 0;
  }

  const haystack = normalizeSearchText(`${option.label} ${option.value}`);
  if (haystack.includes(needle)) {
    return 0;
  }

  let needleIndex = 0;
  for (const character of haystack) {
    if (character === needle[needleIndex]) {
      needleIndex += 1;
      if (needleIndex === needle.length) {
        return 1;
      }
    }
  }
  return null;
}

/**
 * A compact application-rendered select control. Native <select> menus cannot
 * be styled consistently across macOS and Windows, so this control owns both
 * the trigger and the option list while retaining basic keyboard navigation.
 */
export function SelectMenu({
  ariaLabel,
  triggerLabel,
  className,
  disabled = false,
  onChange,
  options,
  searchable = false,
  selectOnArrowKeys = false,
  searchPlaceholder = "搜索…",
  value,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const canOpen = !disabled && options.length > 0;
  const [searchQuery, setSearchQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const popupRef=useRef<HTMLDivElement|null>(null);
  const layer=useAnchoredLayer({open:open&&canOpen,anchor:triggerRef,popup:popupRef,onClose:()=>setOpen(false)});
  const contains=(target:Node|null)=>!!target&&(!!rootRef.current?.contains(target)||!!popupRef.current?.contains(target));
  const previousValueRef = useRef(value);
  const listId = useId();
  const selected = options.find((option) => option.value === value) ?? options[0];
  useEffect(() => { if (!canOpen) setOpen(false); }, [canOpen]);
  const filteredOptions = useMemo(
    () => {
      if (!searchable || !searchQuery.trim()) {
        return options;
      }

      return options
        .map((option, index) => ({ index, option, tier: fuzzyMatchTier(searchQuery, option) }))
        .filter((item): item is { index: number; option: SelectMenuOption; tier: number } => item.tier !== null)
        .sort((left, right) => left.tier - right.tier || left.index - right.index)
        .map((item) => item.option);
    },
    [options, searchable, searchQuery],
  );

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      return;
    }

    if (searchable) {
      const frame = window.requestAnimationFrame(() => searchRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
  }, [open, searchable]);

  // A parent may replace the surrounding form when a selection changes. Keep
  // the popover closed after that controlled value update as well as in the
  // option click handler, so it cannot remain visible after a single click.
  useEffect(() => {
    if (previousValueRef.current === value) return;
    previousValueRef.current = value;
    setOpen(false);
    setSearchQuery("");
  }, [value]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const closeOnOutsidePointer = (event: MouseEvent) => {
      if (!contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
        // macOS WebKit can leave focus on the dialog when a button is clicked.
        // Claim Escape before the dialog's native cancel action closes its owner.
        event.preventDefault();
        event.stopPropagation();
        triggerRef.current?.focus({ preventScroll: true });
        setOpen(false);
        setSearchQuery("");
      }
    };

    document.addEventListener("mousedown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);

  function selectOption(option: SelectMenuOption) {
    if (option.disabled) {
      return;
    }
    // Close before notifying the parent. Some parents replace the option
    // list or switch the surrounding form immediately; doing this first
    // prevents that synchronous update from leaving the popover mounted.
    setOpen(false);
    setSearchQuery("");
    triggerRef.current?.focus({ preventScroll: true });
    onChange(option.value);
  }

  function moveSelection(direction: 1 | -1) {
    const currentIndex = Math.max(0, options.findIndex((option) => option.value === value));
    for (let offset = 1; offset <= options.length; offset += 1) {
      const index = (currentIndex + direction * offset + options.length) % options.length;
      const option = options[index];
      if (!option.disabled) {
        onChange(option.value);
        return;
      }
    }
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (!canOpen) return;
    if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      if (selectOnArrowKeys) moveSelection(event.key === "ArrowDown" ? 1 : -1);
      else setOpen(true);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setOpen((current) => !current);
    }
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!open || event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      // Resume native form traversal at the trigger, including portalled lists.
      triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setSearchQuery("");
      triggerRef.current?.focus({ preventScroll: true });
    } else if (event.key === "Enter" && event.target === searchRef.current) {
      const option = filteredOptions.find((item) => !item.disabled);
      if (option) {
        event.preventDefault();
        selectOption(option);
      }
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
      && (event.target !== searchRef.current || event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const buttons = Array.from(popupRef.current?.querySelectorAll<HTMLButtonElement>(".select-menu__option:enabled") ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : current < 0
        ? (direction === 1 ? 0 : buttons.length - 1)
        : (current + direction + buttons.length) % buttons.length;
      buttons[index].focus({preventScroll:true});
      buttons[index].scrollIntoView({block:"nearest"});
    }
  }

  return (
    <div
      className={`select-menu${className ? ` ${className}` : ""}`}
      ref={rootRef}
      onKeyDown={handleMenuKeyDown}
      onBlur={(event) => {
        if (event.relatedTarget && !contains(event.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        aria-controls={listId}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        className={`select-menu__trigger${open ? " is-open" : ""}`}
        disabled={!canOpen}
        onClick={() => { if (canOpen) setOpen((current) => !current); }}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
        title={selected?.label}
        type="button"
      >
        <span>{triggerLabel ?? selected?.label ?? "暂无选项"}</span>
        <Icon name="chevron-down" height="14" width="14" />
      </button>
      {open && canOpen ? layer.render(
        <div className="select-menu__popover is-glass-overlay" ref={popupRef} popover={layer.popover} data-anchored-layer="true">
          {searchable ? (
            <input
              aria-label={`${ariaLabel}搜索`}
              autoComplete="off"
              className="select-menu__search"
              tabIndex={-1}
              onChange={(event) => setSearchQuery(event.currentTarget.value)}
              placeholder={searchPlaceholder}
              ref={searchRef}
              type="search"
              value={searchQuery}
            />
          ) : null}
          <ul aria-label={ariaLabel} className="select-menu__options" id={listId} role="listbox">
            {filteredOptions.map((option) => {
              const isSelected = option.value === value;
              return (
                <li key={option.value}>
                  <button
                    aria-selected={isSelected}
                    className={`select-menu__option${isSelected ? " is-selected" : ""}`}
                    disabled={option.disabled}
                    onClick={(event) => {
                      // The option disappears on selection. If a caller wraps
                      // this custom control in a label, prevent its default
                      // activation from clicking the trigger and reopening it.
                      event.preventDefault();
                      selectOption(option);
                    }}
                    role="option"
                    tabIndex={-1}
                    title={option.label}
                    type="button"
                  >
                    <span>{option.label}</span>
                    {isSelected ? <Icon name="check" height="14" width="14" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
          {searchable && filteredOptions.length === 0 ? (
            <div className="select-menu__empty">未找到匹配项</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
