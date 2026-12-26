// @ts-nocheck: these imports resolve inside the codebase being drawn, not here.
import { RoomContext } from "@livekit/components-react";
import { ListBox, Select } from "@heroui/react";
import { Room } from "livekit-client";
import { cloneElement, useEffect, useRef, useState } from "react";
import KeyboardShortcutsProvider from "@/components/providers/KeyboardShortcutsProvider";
import { Accordion, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Avatar } from "@/components/ui/avatar";
import { ChartContainer } from "@/components/ui/chart";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputOTP, InputOTPGroup } from "@/components/ui/input-otp";
import { MapMarker, MapView } from "@/components/ui/map";
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from "@/components/ui/message-scroller";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { ReceiptPrinterRoot } from "@/features/pricing/components/receipt-printer/ReceiptPrinterRoot";

/**
 * The parents that parts of a family only work inside. One per family, told by the part's export what it needs around it.
 * A part that opens over the page gets room below, or its picture would end above what opened.
 */

const Open = ({ children, height = 320 }) => <div style={{ minHeight: height }}>{children}</div>;
const Trigger = <button type="button">Open</button>;
const Box = ({ children }) => <div style={{ height: 288, width: "100%" }}>{children}</div>;

const HERE = { longitude: 13.4, latitude: 52.52 };
function MapParent({ name, children }) {
  if (name === "MapView") return <Box>{children}</Box>;
  const inside = /^Marker/.test(name) ? <MapMarker {...HERE}>{children}</MapMarker> : children;
  return <Box><MapView center={[HERE.longitude, HERE.latitude]} zoom={11}>{inside}</MapView></Box>;
}

const SidebarParent = ({ name, children }) => (name === "SidebarProvider" ? children : <SidebarProvider>{children}</SidebarProvider>);

const SERIES = { visitors: { label: "Visitors", color: "#5b7fff" }, signups: { label: "Signups", color: "#f0a04b" } };
const POINTS = Object.entries(SERIES).map(([key, { label, color }], index) => ({ dataKey: key, name: key, value: label, color, payload: { fill: color }, type: "square", index }));
/** A legend and a tooltip say what the chart around them holds, so they are handed two series. */
function ChartParent({ name, children }) {
  if (name === "ChartContainer") return children;
  const part = /LegendContent$/.test(name) ? cloneElement(children, { payload: POINTS, nameKey: undefined })
    : /TooltipContent$/.test(name) ? cloneElement(children, { active: true, label: "March", nameKey: undefined, labelKey: undefined, payload: POINTS.map((point, index) => ({ ...point, value: 186 + index * 119 })) })
    : children;
  return <ChartContainer config={SERIES}><div>{part}</div></ChartContainer>;
}

function DropdownParent({ name, children }) {
  if (name === "DropdownMenu") return children;
  if (name === "DropdownMenuTrigger") return <DropdownMenu>{children}</DropdownMenu>;
  return (
    <Open>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>{Trigger}</DropdownMenuTrigger>
        {name === "DropdownMenuContent" ? children : <DropdownMenuContent>{children}</DropdownMenuContent>}
      </DropdownMenu>
    </Open>
  );
}

/** Radix has no `open` for a context menu: only a right click opens it. */
function RightClicked({ children }) {
  const target = useRef(null);
  useEffect(() => {
    const { left, bottom } = target.current.getBoundingClientRect();
    target.current.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: left, clientY: bottom }));
  }, []);
  return <ContextMenu modal={false}><ContextMenuTrigger asChild><button type="button" ref={target}>Right click</button></ContextMenuTrigger>{children}</ContextMenu>;
}

function ContextParent({ name, children }) {
  if (name === "ContextMenu") return children;
  if (name === "ContextMenuTrigger") return <ContextMenu>{children}</ContextMenu>;
  return <Open><RightClicked>{name === "ContextMenuContent" ? children : <ContextMenuContent>{children}</ContextMenuContent>}</RightClicked></Open>;
}

function SheetParent({ name, children }) {
  if (name === "Sheet") return children;
  const part = name === "SheetTrigger" || name === "SheetContent" ? children : <SheetContent>{children}</SheetContent>;
  return <Open height={480}><Sheet open={name !== "SheetTrigger"}>{name === "SheetTrigger" ? null : <SheetTrigger asChild>{Trigger}</SheetTrigger>}{part}</Sheet></Open>;
}

function PopoverParent({ name, children }) {
  if (name === "Popover") return children;
  if (name !== "PopoverContent") return <Popover>{children}</Popover>;
  return <Open><Popover open><PopoverTrigger asChild>{Trigger}</PopoverTrigger>{children}</Popover></Open>;
}

function TooltipParent({ name, children }) {
  if (name === "Tooltip" || name === "TooltipProvider") return children;
  if (name === "TooltipTrigger") return <Tooltip>{children}</Tooltip>;
  return <Open height={160}><div style={{ paddingTop: 96 }}><Tooltip open><TooltipTrigger asChild>{Trigger}</TooltipTrigger>{children}</Tooltip></div></Open>;
}

function AccordionParent({ name, children }) {
  if (name === "Accordion") return children;
  const part = name === "AccordionItem" ? children : <AccordionItem value="open">{name === "AccordionContent" ? <AccordionTrigger>Details</AccordionTrigger> : null}{children}</AccordionItem>;
  return <Accordion type="single" collapsible defaultValue="open">{part}</Accordion>;
}

const AvatarParent = ({ name, children }) => (name === "Avatar" ? children : <Avatar>{children}</Avatar>);

/** Each part of the scroller sits one level further in than the last. */
function ScrollerParent({ name, children }) {
  if (name === "MessageScrollerProvider") return children;
  let inside = children;
  if (name === "MessageScrollerItem") inside = <MessageScrollerContent>{inside}</MessageScrollerContent>;
  if (name === "MessageScrollerItem" || name === "MessageScrollerContent") inside = <MessageScrollerViewport>{inside}</MessageScrollerViewport>;
  if (/^MessageScroller(Item|Content|Viewport|Button)$/.test(name)) inside = <MessageScroller>{inside}</MessageScroller>;
  return <Box><MessageScrollerProvider>{inside}</MessageScrollerProvider></Box>;
}

const OtpParent = ({ name, children }) => (name === "InputOTP" ? children : <InputOTP maxLength={6} value="4821"><InputOTPGroup>{children}</InputOTPGroup></InputOTP>);
const ReceiptParent = ({ children }) => <ReceiptPrinterRoot>{children}</ReceiptPrinterRoot>;
const ListParent = ({ children }) => <ListBox aria-label="Choices">{children}</ListBox>;
const SelectParent = ({ children }) => <Select aria-label="Choice" placeholder="Choose one"><Select.Trigger>{children}</Select.Trigger></Select>;
const ShortcutsParent = ({ children }) => <KeyboardShortcutsProvider>{children}</KeyboardShortcutsProvider>;
const AppSidebarParent = ({ name, children }) => <ShortcutsParent><SidebarParent name={name}>{children}</SidebarParent></ShortcutsParent>;
function VoiceRoomParent({ children }) {
  const [room] = useState(() => new Room());
  return <RoomContext.Provider value={room}>{children}</RoomContext.Provider>;
}

/** By the end of the file's path. */
export const parents = {
  "components/ui/map.tsx": MapParent,
  "config/openui/components/MapBlockControls.tsx": MapParent,
  "config/openui/components/MapAutoFit.tsx": MapParent,
  "components/ui/sidebar.tsx": SidebarParent,
  "layouts/SidebarLayout.tsx": AppSidebarParent,
  "layouts/SidebarSkeleton.tsx": SidebarParent,
  "components/ui/chart.tsx": ChartParent,
  "components/ui/dropdown-menu.tsx": DropdownParent,
  "components/ui/context-menu.tsx": ContextParent,
  "components/ui/sheet.tsx": SheetParent,
  "components/ui/popover.tsx": PopoverParent,
  "components/ui/tooltip.tsx": TooltipParent,
  "components/ui/accordion.tsx": AccordionParent,
  "components/ui/avatar.tsx": AvatarParent,
  "components/ui/message-scroller.tsx": ScrollerParent,
  "features/chat/components/interface/sections/ChatSection.tsx": ScrollerParent,
  "features/chat/components/interface/layouts/ChatWithMessages.tsx": ScrollerParent,
  "components/ui/input-otp.tsx": OtpParent,
  "features/pricing/components/receipt-printer/ReceiptPrinterStatus.tsx": ReceiptParent,
  "features/pricing/components/receipt-printer/ReceiptPrinterOutput.tsx": ReceiptParent,
  "components/shared/GaiaListBoxItem.tsx": ListParent,
  "components/shared/GaiaSelectValue.tsx": SelectParent,
  "features/settings/components/SettingsMenu.tsx": ShortcutsParent,
  "components/layout/sidebar/UserContainer.tsx": ShortcutsParent,
  "features/chat/components/voice-agent/agent-control-bar.tsx": VoiceRoomParent,
  "features/chat/components/voice-agent/VoiceCustomizePopover.tsx": VoiceRoomParent,
};
