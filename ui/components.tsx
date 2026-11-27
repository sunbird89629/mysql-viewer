import { useLayoutEffect, useRef, useState } from "preact/hooks"
import type { JSXInternal } from "preact/src/jsx"
import type { ReadonlyDeep } from "type-fest"
import * as remote from "./remote"
import { render } from "preact"

/** Typed version of `<select>` */
export const Select = <T extends string>(props: { options: Record<T, { text?: string, disabled?: boolean, disabledReason?: string, group?: string }>, value: T, onChange: (value: T) => void, onContextMenu?: (ev: JSXInternal.TargetedMouseEvent<HTMLSelectElement>) => void, style?: JSXInternal.CSSProperties, tabIndex?: number, class?: string, "data-testid"?: string }) => {
    const ref1 = useRef<HTMLSelectElement>(null)
    const ref2 = useRef<HTMLSelectElement>(null)
    useLayoutEffect(() => {
        // Auto resize the width of `<select>` base on the current value: https://stackoverflow.com/questions/20091481/auto-resizing-the-select-element-according-to-selected-options-width
        if (!ref1.current || !ref2.current) { return }
        ref1.current.style.width = ref2.current.offsetWidth + "px"
    })  // skip the second argument

    const groups = new Map<string | undefined, string[]>()
    for (const [value, { group }] of Object.entries(props.options) as [T, (typeof props.options)[T]][]) {
        if (!groups.has(group)) { groups.set(group, []) }
        groups.get(group)!.push(value)
    }

    return <>
        <select
            autocomplete="off"
            value={props.value}
            style={props.style}
            class={"pl-[15px] pr-[15px] " + (props.class ?? "")}
            ref={ref1}
            onChange={(ev) => props.onChange(ev.currentTarget.value as T)}
            tabIndex={props.tabIndex}
            onContextMenu={props.onContextMenu}
            data-testid={props["data-testid"]}>{
                ([...groups.entries()] as [string, T[]][]).map(([group, values]) => {
                    const options = values.map((value) => <option value={value} disabled={props.options[value].disabled} title={props.options[value].disabled ? props.options[value].disabledReason : undefined}>{props.options[value].text ?? value}</option>)
                    if (group === undefined) {
                        return options
                    }
                    return <optgroup label={group}>{options}</optgroup>
                })
            }</select>

        {/* Hidden replication for auto resizing */}
        <span class="select-none inline-block pointer-events-none w-0 h-0 overflow-hidden">
            <select autocomplete="off" tabIndex={-1} value={props.value} style={{ ...props.style, visibility: "hidden" }} class={"pl-[15px] pr-[15px] " + (props.class ?? "")} ref={ref2} onChange={(ev) => props.onChange(ev.currentTarget.value as T)}>
                <option value={props.value} tabIndex={-1}>{props.options[props.value].text ?? props.value}</option>
            </select>
        </span>
    </>
}

export const Button = (props: { class?: string, disabled?: boolean, children?: preact.ComponentChildren, style?: JSXInternal.CSSProperties, title?: string, secondary?: boolean, onClick?: () => void, "data-testid"?: string }) =>
    <button disabled={props.disabled} style={props.style} class={"border-0 outline-0 pl-2 pr-2 cursor-pointer [font-family:inherit] disabled:cursor-not-allowed disabled:text-gray-500 disabled:bg-gray-300 focus:outline focus:outline-2 focus:outline-blue-300 " + (props.secondary ? "text-fg-secondary bg-secondary hover:bg-secondary-hover " : "bg-primary hover:bg-primary-hover text-fg-primary ") + (props.class ?? "")} onClick={props.onClick} title={props.title} data-testid={props["data-testid"]}>{props.children}</button>

/** {@link useRef} but persists the value to the server. */
export const persistentRef = <T extends unknown>(key: string, defaultValue: T) => {
    return useState(() => {
        let value: ReadonlyDeep<T> = remote.getState(key) ?? defaultValue as ReadonlyDeep<T>
        return {
            get current(): ReadonlyDeep<T> { return value },
            set current(newValue: ReadonlyDeep<T>) { remote.setState(key, value = newValue).catch(console.error) },
        }
    })[0]
}

export const Checkbox = (props: { style?: JSXInternal.CSSProperties, checked: boolean, onChange: (value: boolean) => void, text: string, tabIndex?: number, class?: string }) =>
    <label class={"select-none mr-2 cursor-pointer border-b-[1px] border-gray-500 text-black " + (props.checked ? "" : "text-opacity-40 ") + (props.class ?? "")} tabIndex={props.tabIndex ?? 0} style={props.style} onClick={() => props.onChange(!props.checked)} onKeyDown={(ev) => { if (["Enter", "Space"].includes(ev.code)) { props.onChange(!props.checked) } }}>
        {props.text}
    </label>

/** Displays text in blue. */
export const Highlight = (props: { children: preact.ComponentChildren, "data-testid"?: string }) => <span class="text-primary-highlight" data-testid={props["data-testid"]}>{props.children}</span>

/** Change background color for a short time. */
export const flash = (element: Element) => {
    element.classList.remove("flash")
    setTimeout(() => { element.classList.add("flash") }, 50)
}

export const renderContextmenu = (ev: MouseEvent, component: preact.ComponentChild) => {
    ev.preventDefault()
    const dialog = document.querySelector<HTMLDialogElement>("#contextmenu")!
    dialog.style.left = ev.pageX + "px"
    dialog.style.top = ev.pageY + "px"
    render(component, dialog)
    dialog.showModal()
}
