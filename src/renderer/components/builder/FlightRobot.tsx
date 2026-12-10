/**
 * ⚠️ LOCKED FILE
 * Farewise integration is working.
 * DO NOT modify searchFlightsApi, date handling, or open-jaw logic.
 * UI changes must NOT touch search logic.
 */
// Minimal type for FlightInfo to satisfy TypeScript
import type { FlightInfo } from "../../contexts/FlightInfoContext";
import React, { useState, useEffect } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from "@/components/ui/tooltip";
import { Calendar } from "@/components/ui/calendar";

import SectionDivider from "@/components/SectionDivider";
import FlightResultCard from "./FlightResultCard";
import { useTemplateStore } from "@/store/useTemplateStore";
// useFlightStore removed – results are now local state per instance (multi-tab support)

import {
  Plane,
  Search,
  AlertCircle,
  Star,
  Clock,
  CalendarIcon,
  TrendingDown,
  Trophy,
  FileDown,
  RotateCcw,
  Info,
  AlertTriangle,
  ChevronDown,
} from "lucide-react";

import { toast } from "sonner";
import { cn } from "@/lib/utils";

import { format, addYears } from "date-fns";
import { nb as nbFns, da as daFns } from "date-fns/locale";

import type { DayPickerLocale } from "react-day-picker";
import { nb as nbPicker, da as daPicker } from "react-day-picker/locale";

import { useLanguage } from "@/contexts/LanguageContext";
import {
  searchFlights,
  FlightOffer,
  airlineNames,
} from "@/lib/flightRobotClient";
import { describeItineraryAirlines, describeSegmentAirline, priceEstimateExplanations } from "@/lib/flightDisplay";
import { useFlightInfo } from "@/contexts/FlightInfoContext";
import {
  extractDataSource,
  createReservation,
  openFarewiseBooking,
} from "@/services/FarewiseBookingService";

// =============================================================================
// TYPES
// =============================================================================

interface ProcessedFlight {
  id: string;
  outbound: {
    departure: string;
    arrival: string;
    departureTime: string;
    arrivalTime: string;
    duration: string;
    stops: number;
    airlines: string[]; // IATA codes for matching
    airlineNames?: string[]; // Full names for display (optional for backward compatibility)
    segments: string;
  };
  inbound?: {
    departure: string;
    arrival: string;
    departureTime: string;
    arrivalTime: string;
    duration: string;
    stops: number;
    airlines: string[]; // IATA codes for matching
    airlineNames?: string[]; // Full names for display (optional for backward compatibility)
    segments: string;
  };
  price: number;
  personPrice?: number;
  totalPrice: number;
  adultsCount: number;
  childrenCount: number;
  adultPrice?: number;
  childPrice?: number; // Ekte barnepris per person fra Farewise hvis tilgjengelig
  adultPriceEstimated?: boolean;
  childPriceEstimated?: boolean;
  currency: string;
  fareType?: "NEGOTIATED" | "PUBLIC";
  travelClass?: "ECONOMY" | "BUSINESS" | "FIRST";
  isRecommended: boolean;
  recommendReason?: string;
  rawOffer?: FlightOffer;
  totalDurationMinutes: number; // Max single leg duration (for filtering)
  combinedDurationMinutes?: number; // Combined out+in duration (for scoring)
  hasNightFlight: boolean;
  hasInvalidOsloLayover?: boolean; // Oslo layover too short (utreise: 2t sommer/1t44m vinter, hjemreise: 2t30m)
  hasKlmAfMidnightReturn?: boolean; // KLM/AF return departs 00:00-01:31 (allowed but show warning)
  searchDate?: string;
  nightsDiff?: number;
}

interface MainResults {
  bestAndCheapest: ProcessedFlight | null;  // Best overall (good time + good price)
  cheapest: ProcessedFlight | null;         // Absolutely cheapest
}

interface ExtendedResults {
  best: ProcessedFlight | null;     // Best allowing night flights / longer time
  cheapest: ProcessedFlight | null; // Cheapest allowing night flights / longer time
}

function flightAirlines(flight: ProcessedFlight, language: string): string {
  return describeItineraryAirlines(
    flight.rawOffer?.itineraries.flatMap(itinerary => itinerary.segments) ?? [],
    language === "da" ? "da" : "no",
    flight.rawOffer?.rawRecommendation?.carriers ?? []
  );
}

function AlternativePrice({ flight, language }: { flight: ProcessedFlight; language: string }) {
  const explanations = priceEstimateExplanations(flight, language === "da" ? "da" : "no");
  return (
    <span className="text-right">
      <span className="text-sm font-semibold">
        {flight.personPrice == null
          ? (language === "da" ? "Pris ikke tilgængelig" : "Pris ikke tilgjengelig")
          : `${flight.personPrice.toLocaleString(language === "da" ? "da-DK" : "nb-NO", { maximumFractionDigits: 2 })} ${flight.currency}`}
      </span>
      {explanations.length > 0 && (
        <span className="block max-w-[280px] text-xs text-amber-800">{explanations.join(" ")}</span>
      )}
    </span>
  );
}

// =============================================================================
// CONSTRAINTS (HARD LIMITS)
// =============================================================================

// 1. BESTE OG BILLIGSTE: Maks 20t (OSL/HAM/CPH) eller 22t (BLL, AAL, TRD, SVG, BGO, KRS, TRF)
function getMaxBestAndCheapestDurationHours(departureAirport: string): number {
  const MAJOR_HUBS = ['OSL', 'HAM', 'CPH'];
  return MAJOR_HUBS.includes(departureAirport.toUpperCase()) ? 20 : 22;
}

// 2. BESTE KVALITET: Maks 17t (HAM/CPH/OSL) eller 19.5t (BLL, AAL, TRD, SVG, BGO, KRS, TRF)
function getMaxBestQualityDurationHours(departureAirport: string): number {
  const PREMIUM_HUBS = ['HAM', 'CPH', 'OSL'];
  const code = departureAirport.toUpperCase();
  
  if (PREMIUM_HUBS.includes(code)) return 17;
  return 19.5; // BLL, AAL, TRD, SVG, BGO, KRS, TRF
}

const MAX_EXTENDED_DURATION_HOURS = 23;  // 3. BILLIGSTE: maks 23 timer
const NIGHT_START_MINUTES = 0;            // Night period starts 00:00 (0 minutes)
const NIGHT_END_MINUTES = 330;             // Night period ends 05:30 (5*60 + 30 = 330 minutes)
const RETURN_NIGHT_END = "05:30";         // Hjemreise fra Tanzania før 05:30 er nattfly

// =============================================================================
// TRANSLATIONS
// =============================================================================

const translations = {
  no: {
    title: "FLYROBOTT",
    subtitle: "Finn beste flyruter til Tanzania",
    from: "Fra",
    to: "Til",
    returnFrom: "Retur fra",
    returnTo: "Retur til",
    departDate: "Avreisedato",
    returnDate: "Hjemreisedato",
    passengers: "Voksne",
    children: "Barn (0-11 år)",
    passenger: "passasjer",
    passengersPlural: "passasjerer",
    search: "Søk flyreiser",
    searching: "Søker...",
    selectDeparture: "Velg avreisested",
    selectDestination: "Velg destinasjon",
    recommended: "Anbefalt",
    bestAndCheapest: "Beste og billigste",
    cheapest: "Billigste",
    beste: "Beste",
    bestQualityDesc: "Beste reise etter varighet og forbindelser",
    cheapestWithFlexibility: "Billigste (maks 23t, ingen nattfly)",
    bestExtended: "Beste (utvidet)",
    cheapestExtended: "Billigste (utvidet)",
    outbound: "UTREISE",
    inbound: "HJEMREISE",
    stops: "mellomlanding",
    stopsPlural: "mellomlandinger",
    direct: "Direkte",
    price: "Pris",
    perPerson: "per person",
    copy: "Kopier",
    copied: "Kopiert",
    noResults: "Ingen flyreiser funnet",
    error: "Kunne ikke søke fly",
    fillFields: "Fyll ut alle obligatoriske felt",
    duration: "Reisetid",
    flexibleDates: "Fleksible datoer ±",
    flexibleDatesInfo: "Søker på alternative datoer før og etter valgt avreisedato. Bruker samme kriterier som 'Beste og billigste' (maks 20-22t, ingen nattfly). Viser det beste og billigste alternativet i perioden.",
    nights: "",
    addNights: "Legg til netter +",
    addNightsInfo: "Søker flyreiser med lengre opphold (flere netter på destinasjonen). Bruker samme kriterier som 'Beste og billigste' (maks 20-22t, ingen nattfly). Viser det beste og billigste alternativet med ekstra netter.",
    removeNights: "Fjern netter -",
    removeNightsInfo: "Søker flyreiser med kortere opphold (færre netter på destinasjonen). Bruker samme kriterier som 'Beste og billigste' (maks 20-22t, ingen nattfly). Viser det beste og billigste alternativet med færre netter.",
    nightsExtra: "",
    nightsLess: "",
    mainResults: "Hovedresultater",
    mainResultsDesc: "Max 20-22t reisetid, ingen nattfly (utreise 00:00-05:30, hjemreise 00:00-05:30, KLM/AF fra 01:32)",
    extendedResults: "Utvidede alternativer",
    extendedResultsDesc: "Maks 23t reisetid, ingen nattfly",
    cheaperFlexible: "Beste og Billigste med andre datoer",
    cheaperExtended: "Beste og Billigste med",
    extraNights: "ekstra netter",
    fewerNights: "færre netter",
    withBaggage: "Med bagasje",
    noMainResults: "Ingen reiser innenfor hovedkriterier",
    noExtendedResults: "Ingen utvidede alternativer",
    seats: "seter",
    layover: "mellomland.",
    dateInterval: "Dato-intervall",
    dateIntervalInfo: "Søker på alle datoer i perioden med valgt antall netter. Bruker samme kriterier som 'Beste og billigste' (maks 20-22t, ingen nattfly). Viser det beste og billigste alternativet i hele perioden, og andre datoer med lignende pris (±600 kr).",
    earliestDeparture: "Tidligste avreise",
    latestDeparture: "Seneste hjemreise",
    searchInInterval: "Søk billigste i periode",
    iataPlaceholder: "IATA (f.eks. OSL)",
    showDetails: "Vis detaljer",
    hideDetails: "Skjul detaljer",
    noFlightsFound: "Ingen flyreiser funnet som oppfyller kriteriene",
    noFlightsMainCriteria: "Ingen flyreiser innenfor hovedkriterier (max 20-22t, ingen nattfly: utreise 00:00-05:30, hjemreise 00:00-05:30, KLM/AF fra 01:32)",
    onlyLongerFlights: "Det finnes kun flyreiser med lengre reisetid (over 23 timer)",
    tryExtendingSearch: "Prøv å utvide søket eller endre datoene",
    preferredAirline: "Velg/fravalg flyselskap",
    preferredAirlineInfo: "Filtrer søket til å kun vise resultater med valgte flyselskap, eller utelukk flyselskap fra søket. Du kan velge flere flyselskap. Resultatet vises som egne kategorier sammen med hovedresultatene.",
    selectAirline: "Velg flyselskap",
    noPreferredAirlineResults: "Ingen resultater funnet med valgt flyselskap som passer til kriteriene",
    allowTwoStopBB: "Tillat 2-stopp i B&B hvis billigere",
    allowTwoStopBBInfo: "Som standard vises kun ruter med maks ett stopp per flyben i 'Beste og billigste'. Kryss av for å la en billigere rute med 2 stopp velges.",
  },
  da: {
    title: "FLYROBOT",
    subtitle: "Find bedste flyruter til Tanzania",
    from: "Fra",
    to: "Til",
    returnFrom: "Retur fra",
    returnTo: "Retur til",
    departDate: "Afrejsedato",
    returnDate: "Returdato",
    passengers: "Voksne",
    children: "Børn (0-11 år)",
    passenger: "passager",
    passengersPlural: "passagerer",
    search: "Søg flyrejser",
    searching: "Søger...",
    selectDeparture: "Vælg afrejsested",
    selectDestination: "Vælg destination",
    recommended: "Anbefalet",
    bestAndCheapest: "Bedste og billigste",
    cheapest: "Billigste",
    beste: "Bedste",
    bestQualityDesc: "Bedste rejse efter varighed og forbindelser",
    cheapestWithFlexibility: "Billigste (maks 23t, ingen natfly)",
    bestExtended: "Bedste (udvidet)",
    cheapestExtended: "Billigste (udvidet)",
    outbound: "UDREJSE",
    inbound: "HJEMREJSE",
    stops: "mellemlanding",
    stopsPlural: "mellemlandinger",
    direct: "Direkte",
    price: "Pris",
    perPerson: "per person",
    copy: "Kopier",
    copied: "Kopieret",
    noResults: "Ingen flyrejser fundet",
    error: "Kunne ikke søge fly",
    fillFields: "Udfyld alle obligatoriske felter",
    duration: "Rejsetid",
    flexibleDates: "Fleksible datoer ±",
    flexibleDatesInfo: "Søger på alternative datoer før og efter valgt afrejsedato. Bruger samme kriterier som 'Bedste og billigste' (maks 20-22t, ingen natfly). Viser det bedste og billigste alternativ i perioden.",
    nights: "",
    addNights: "Tilføj nætter +",
    addNightsInfo: "Søger flyrejser med længere ophold (flere nætter på destinationen). Bruger samme kriterier som 'Bedste og billigste' (maks 20-22t, ingen natfly). Viser det bedste og billigste alternativ med ekstra nætter.",
    removeNights: "Fjern nætter -",
    removeNightsInfo: "Søger flyrejser med kortere ophold (færre nætter på destinationen). Bruger samme kriterier som 'Bedste og billigste' (maks 20-22t, ingen natfly). Viser det bedste og billigste alternativ med færre nætter.",
    nightsExtra: "",
    nightsLess: "",
    mainResults: "Hovedresultater",
    mainResultsDesc: "Max 20-22t rejsetid, ingen natfly (udrejse 00:00-05:30, hjemrejse 00:00-05:30, KLM/AF fra 01:32)",
    extendedResults: "Udvidede alternativer",
    extendedResultsDesc: "Maks 23t rejsetid, ingen natfly",
    cheaperFlexible: "Bedste og Billigste med andre datoer",
    cheaperExtended: "Bedste og Billigste med",
    extraNights: "ekstra nætter",
    fewerNights: "færre nætter",
    withBaggage: "Med bagage",
    noMainResults: "Ingen rejser inden for hovedkriterier",
    noExtendedResults: "Ingen udvidede alternativer",
    seats: "sæder",
    layover: "mellemland.",
    dateInterval: "Datointerval",
    dateIntervalInfo: "Søger på alle datoer i perioden med valgt antal nætter. Bruger samme kriterier som 'Bedste og billigste' (maks 20-22t, ingen natfly). Viser det bedste og billigste alternativ i hele perioden, og andre datoer med lignende pris (±600 kr).",
    earliestDeparture: "Tidligste afrejse",
    latestDeparture: "Seneste hjemrejse",
    searchInInterval: "Søg billigste i periode",
    iataPlaceholder: "IATA (f.eks. CPH)",
    showDetails: "Vis detaljer",
    hideDetails: "Skjul detaljer",
    noFlightsFound: "Ingen flyrejser fundet som opfylder kriterierne",
    noFlightsMainCriteria: "Ingen flyrejser inden for hovedkriterier (max 20-22t, ingen natfly: udrejse 00:00-05:30, hjemrejse 00:00-05:30, KLM/AF fra 01:32)",
    onlyLongerFlights: "Der findes kun flyrejser med længere rejsetid (over 23 timer)",
    tryExtendingSearch: "Prøv at udvide søgningen eller ændre datoerne",
    preferredAirline: "Vælg/fravælg flyselskab",
    preferredAirlineInfo: "Filtrer søgningen til kun at vise resultater med valgte flyselskaber, eller udeluk flyselskaber fra søgningen. Du kan vælge flere flyselskaber. Resultatet vises som egne kategorier sammen med hovedresultaterne.",
    selectAirline: "Vælg flyselskab",
    noPreferredAirlineResults: "Ingen resultater fundet med valgt flyselskab som passer til kriterierne",
    allowTwoStopBB: "Tillad 2-stop i B&B hvis billigere",
    allowTwoStopBBInfo: "Som standard vises kun ruter med højst ét stop pr. flyben i 'Bedste og billigste'. Sæt hak for at lade en billigere rute med 2 stop blive valgt.",
  },
};

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

function formatDuration(isoDuration: string): string {
  const match = isoDuration.match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  if (!match) return isoDuration;
  const hours = match[1] ? `${match[1]}t` : "";
  const minutes = match[2] ? ` ${match[2]}m` : "";
  return (hours + minutes).trim();
}

function formatTime(isoDateTime: string): string {
  // Parse ISO string and extract time components directly to show airport local time
  // Example: "2026-02-17T19:45:00+03:00" (Dar es Salaam) should show 19:45, not converted
  const date = new Date(isoDateTime);
  
  // Extract timezone offset from ISO string if present
  const tzMatch = isoDateTime.match(/([+-]\d{2}:\d{2}|Z)$/);
  
  if (tzMatch) {
    // ISO string has timezone info - use UTC and format to show the original time
    const hours = date.getUTCHours();
    const minutes = date.getUTCMinutes();
    
    // Parse timezone offset
    let offsetMinutes = 0;
    if (tzMatch[1] !== 'Z') {
      const [offsetHours, offsetMins] = tzMatch[1].split(':').map(s => parseInt(s.replace('+', '')));
      offsetMinutes = offsetHours * 60 + (offsetHours < 0 ? -offsetMins : offsetMins);
    }
    
    // Apply offset to get local airport time
    const totalMinutes = hours * 60 + minutes + offsetMinutes;
    const localHours = Math.floor(totalMinutes / 60) % 24;
    const localMinutes = totalMinutes % 60;
    
    return `${String(localHours).padStart(2, '0')}:${String(localMinutes).padStart(2, '0')}`;
  }
  
  // Fallback: no timezone in string, use as-is
  return date.toLocaleTimeString("no-NO", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC", // Interpret as UTC to avoid double conversion
  });
}

function formatDateShort(isoDateTime: string, language: string): string {
  // Extract date directly from ISO string to show the airport's local date.
  // Using new Date() would convert to OS timezone (e.g. UTC+2 Norway) and push
  // late-night UTC times past midnight, showing the wrong date.
  // The YYYY-MM-DD in the ISO string is always the correct local airport date.
  const dateMatch = isoDateTime.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (dateMatch) {
    const [, year, month, day] = dateMatch;
    const date = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
    return date.toLocaleDateString(language === "da" ? "da-DK" : "nb-NO", {
      day: "numeric",
      month: "short",
    });
  }
  return new Date(isoDateTime).toLocaleDateString(language === "da" ? "da-DK" : "nb-NO", {
    day: "numeric",
    month: "short",
  });
}

function getTotalMinutes(isoDuration: string): number {
  const match = isoDuration.match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  if (!match) return 9999;
  const hours = parseInt(match[1] || "0");
  const minutes = parseInt(match[2] || "0");
  return hours * 60 + minutes;
}

/**
 * Check if a time falls in the night period
 * Parse time directly from ISO string to avoid timezone conversion issues
 */
function isNightTime(dateTimeStr: string, startTime: string = "00:00", endTime: string = "05:30"): boolean {
  // Parse time directly from ISO string: "2026-05-06T04:05:00+00:00"
  const timeMatch = dateTimeStr.match(/T(\d{2}):(\d{2})/);
  if (!timeMatch) {
    console.warn(`❌ Could not parse time from: ${dateTimeStr}`);
    return false;
  }
  
  const hours = parseInt(timeMatch[1]);
  const minutes = parseInt(timeMatch[2]);
  const timeInMinutes = hours * 60 + minutes;
  
  // Parse start and end times (HH:MM format)
  const [startHours, startMins] = startTime.split(':').map(Number);
  const [endHours, endMins] = endTime.split(':').map(Number);
  const startMinutes = startHours * 60 + startMins;
  const endMinutes = endHours * 60 + endMins;
  
  const isNight = timeInMinutes >= startMinutes && timeInMinutes < endMinutes;
  
  // Debug logging to track what's happening
  console.log(`🕐 TIME CHECK: ${dateTimeStr} → ${hours.toString().padStart(2,'0')}:${minutes.toString().padStart(2,'0')} → ${timeInMinutes} minutes → ${isNight ? 'NIGHT (BLOCKED)' : 'DAY (OK)'}`);
  
  return isNight;
}

/**
 * Check if flight has problematic night arrival/departure at CRITICAL ENDPOINTS ONLY:
 * BLOCKED: Arrival at final destination (JRO/ZNZ/DAR) between specified night period
 * BLOCKED: Departure from origin on return leg (JRO/ZNZ/DAR) between 00:00-05:30
 * EXCEPTION: KLM (KL) and Air France (AF) have more lenient return window: 01:32-05:30 (allows t.o.m. 01:31)
 * OK: Night layovers in between are allowed (ADD, DOH, AMS, etc)
 */
function hasProblematicNightFlight(
  offer: FlightOffer, 
  allowNightFlights: boolean = false,
  nightStart: string = "00:00",
  nightEnd: string = "05:30"
): boolean {
  // If night flights are allowed, don't filter them
  if (allowNightFlights) {
    return false;
  }
  
  // Check OUTBOUND: arrival at final destination in Africa
  const outboundItinerary = offer.itineraries[0];
  const lastOutboundSegment = outboundItinerary.segments[outboundItinerary.segments.length - 1];
  const outboundArrivalTime = lastOutboundSegment.arrival.at;
  
  // Debug: Log flight details for Turkish Airlines
  const carrierCodes = outboundItinerary.segments.map(seg => seg.carrierCode);
  const hasTurkish = carrierCodes.includes('TK');
  if (hasTurkish) {
    console.log(`🛫 TURKISH FLIGHT CHECK - Carriers: ${carrierCodes.join(', ')}, Arrival: ${outboundArrivalTime}, Destination: ${lastOutboundSegment.arrival.iataCode}`);
  }

  if (isNightTime(outboundArrivalTime, nightStart, nightEnd)) {
    if (hasTurkish) {
      console.log(`❌ BLOCKING Turkish flight - arrives at night: ${outboundArrivalTime}`);
    }
    return true; // BLOCKED: arrives at destination during night
  }

  // Check RETURN: departure from origin in Africa
  if (offer.itineraries.length > 1) {
    const returnItinerary = offer.itineraries[1];
    const firstReturnSegment = returnItinerary.segments[0];
    const returnDepartureTime = firstReturnSegment.departure.at;
    
    // Get all carrier codes for return itinerary
    const returnCarrierCodes = returnItinerary.segments.map(seg => seg.carrierCode);
    const hasKLM = returnCarrierCodes.includes('KL');
    const hasAF = returnCarrierCodes.includes('AF');
    const hasReturnTurkish = returnCarrierCodes.includes('TK');
    
    // Debug logging
    if (hasReturnTurkish) {
      console.log(`🛬 TURKISH RETURN CHECK - Carriers: ${returnCarrierCodes.join(', ')}, Departure: ${returnDepartureTime}, Origin: ${firstReturnSegment.departure.iataCode}`);
    }

    // KLM and AF have different night window: 01:32-05:30 (allows departure t.o.m. 01:31)
    // Other airlines: 00:00-05:30 (stricter)
    const klmAfNightStart = "01:32";
    const klmAfNightEnd = RETURN_NIGHT_END;
    
    if (hasKLM || hasAF) {
      // Check KLM/AF with their own time window (01:32-05:30)
      if (isNightTime(returnDepartureTime, klmAfNightStart, klmAfNightEnd)) {
        console.log(`❌ BLOCKING KLM/AF return - departs 01:32-05:30: ${returnDepartureTime}`);
        return true;
      }
    } else {
      // Check other airlines with standard time window (00:00-05:30)
      if (isNightTime(returnDepartureTime, nightStart, RETURN_NIGHT_END)) {
        if (hasReturnTurkish) {
          console.log(`❌ BLOCKING Turkish return flight - departs at night: ${returnDepartureTime}`);
        }
        return true; // BLOCKED: departs from return origin during night
      }
    }
  }

  return false; // OK: no problematic night flights at critical endpoints
}

/**
 * Check if flight has Oslo layover that is too short.
 * Only applies to Norwegian flights (NO language).
 *
 * Rules:
 *  - UTREISE (itinerary[0]): ≥2t i sommersesongen (1 apr – 15 okt), ≥1t44m i vintersesongen (16 okt – 31 mar)
 *  - HJEMREISE (itinerary[1+]): alltid ≥2t30m
 */
function hasInvalidOsloLayover(offer: FlightOffer): boolean {
  for (let iIdx = 0; iIdx < offer.itineraries.length; iIdx++) {
    const itinerary = offer.itineraries[iIdx];
    const isInbound = iIdx > 0; // 0 = utreise, 1+ = hjemreise
    const segments = itinerary.segments;

    for (let i = 0; i < segments.length - 1; i++) {
      const currentSeg = segments[i];
      const nextSeg = segments[i + 1];

      // Er dette en Oslo-mellomlanding?
      if (currentSeg.arrival.iataCode === 'OSL' && nextSeg.departure.iataCode === 'OSL') {
        const arrivalTime = new Date(currentSeg.arrival.at);
        const departureTime = new Date(nextSeg.departure.at);
        const layoverMinutes = (departureTime.getTime() - arrivalTime.getTime()) / (1000 * 60);

        let minLayoverMinutes: number;
        if (isInbound) {
          // Hjemreise: alltid minst 2t30m
          minLayoverMinutes = 150;
        } else {
          // Utreise: sesongbasert
          // Sommer: 1 april – 15 oktober → 2 timer
          // Vinter: 16 oktober – 31 mars → 1t44m
          const depDate = new Date(nextSeg.departure.at);
          const month = depDate.getUTCMonth() + 1; // 1-12
          const day = depDate.getUTCDate();
          const isSummer =
            (month > 4 || (month === 4 && day >= 1)) &&
            (month < 10 || (month === 10 && day <= 15));
          minLayoverMinutes = isSummer ? 120 : 104;
        }

        if (layoverMinutes < minLayoverMinutes) {
          console.log(`⚠️ Invalid Oslo layover: ${Math.round(layoverMinutes)} min (min ${minLayoverMinutes} min, ${isInbound ? 'hjemreise' : 'utreise'})`);
          return true; // BLOKKERT: for kort mellomlanding i Oslo
        }
      }
    }
  }

  return false; // OK: ingen Oslo-mellomlanding, eller alle er tilstrekkelig lange
}

/**
 * Check if return flight departs after midnight (00:00-01:31) for KLM/AF
 * This is allowed but should show a warning to users
 */
function hasKlmAfMidnightReturn(offer: FlightOffer): boolean {
  if (offer.itineraries.length > 1) {
    const returnItinerary = offer.itineraries[1];
    const firstReturnSegment = returnItinerary.segments[0];
    const returnDepartureTime = firstReturnSegment.departure.at;
    
    // Check if it's KLM or AF
    const returnCarrierCodes = returnItinerary.segments.map(seg => seg.carrierCode);
    const hasKLM = returnCarrierCodes.includes('KL');
    const hasAF = returnCarrierCodes.includes('AF');
    
    if (hasKLM || hasAF) {
      // Parse time from ISO string
      const timeMatch = returnDepartureTime.match(/T(\d{2}):(\d{2})/);
      if (timeMatch) {
        const hours = parseInt(timeMatch[1]);
        const minutes = parseInt(timeMatch[2]);
        const timeInMinutes = hours * 60 + minutes;
        
        // Check if between 00:00-01:31 (0-91 minutes after midnight)
        if (timeInMinutes >= 0 && timeInMinutes <= 91) {
          return true;
        }
      }
    }
  }
  return false;
}

function addDays(dateStr: string, days: number): string {
  const date = new Date(dateStr);
  date.setDate(date.getDate() + days);
  return date.toISOString().split('T')[0];
}

function calculateNights(depDate: string, retDate: string): number {
  const dep = new Date(depDate);
  const ret = new Date(retDate);
  return Math.round((ret.getTime() - dep.getTime()) / (1000 * 60 * 60 * 24));
}

// =============================================================================
// FLIGHT PROCESSING
// =============================================================================

function processFlightOffers(
  offers: FlightOffer[],
  searchInfo?: { date: string; nightsDiff: number },
  passengerCount: number = 1,
  allowNightFlights: boolean = false,
  nightStart: string = "00:30",
  nightEnd: string = "05:50",
  excludeAirlines: string[] = []
): ProcessedFlight[] {
  return offers.map((offer): ProcessedFlight => {
    const outboundItinerary = offer.itineraries?.[0];
    const inboundItinerary = offer.itineraries?.[1];

    // Skip offers with missing data
    if (!outboundItinerary) {
      console.warn('⚠️ Skipping offer with missing outbound itinerary:', offer.id);
      return null as any; // Will be filtered out
    }

    const processItinerary = (itinerary: typeof outboundItinerary) => {
      if (!itinerary?.segments || itinerary.segments.length === 0) {
        return null;
      }

      const firstSeg = itinerary.segments[0];
      const lastSeg = itinerary.segments[itinerary.segments.length - 1];
      const airlines = [...new Set(itinerary.segments.map(s => s.carrierCode))];
      const stops = itinerary.segments.length - 1;

      // Debug logging for EK flights
      if (airlines.includes('EK')) {
        console.log('🔍 Found EK in segment carriers:', {
          route: `${firstSeg.departure.iataCode} → ${lastSeg.arrival.iataCode}`,
          carriers: airlines,
          segments: itinerary.segments.map(s => `${s.departure.iataCode}-${s.arrival.iataCode}: ${s.carrierCode}`)
        });
      }

      const segmentDetails = itinerary.segments.map(seg =>
        `${seg.carrierCode}${seg.number}`
      ).join(" → ");

      return {
        departure: firstSeg.departure.iataCode,
        arrival: lastSeg.arrival.iataCode,
        departureTime: firstSeg.departure.at,
        arrivalTime: lastSeg.arrival.at,
        duration: itinerary.duration || "PT0H0M",
        stops,
        airlines: airlines, // Keep IATA codes (ET, QR, etc.) for matching
        airlineNames: airlines.map(code => airlineNames[code] || code), // Full names for display only
        segments: segmentDetails,
      };
    };

    const outbound = processItinerary(outboundItinerary);
    const inbound = inboundItinerary ? processItinerary(inboundItinerary) : undefined;

    if (!outbound) {
      console.warn('⚠️ Skipping offer with invalid outbound data:', offer.id);
      return null as any;
    }

    // Debug EK flights - check duration format
    const hasEK = outbound.airlines.includes('EK') || (inbound?.airlines.includes('EK') ?? false);
    if (hasEK) {
      console.log('🔍 EK DURATION in processFlightOffer:', {
        id: offer.id,
        'outbound.duration': outbound.duration,
        'inbound.duration': inbound?.duration,
        'offer.fareType': offer.fareType,
        'offer.price': offer.price,
      });
    }

    // Beregn varighet fra API-feltets PT-streng (f.eks. PT21H40M) — dette er alltid korrekt.
    // Timestamp-differansen er IKKE pålitelig: Amadeus tagger alle tider som +00:00 uavhengig
    // av faktisk tidssone, så arr-dep gir feil svar for ruter som krysser tidssoner.
    const calcDuration = (ptDuration: string, dep: string, arr: string): number => {
      const fromPT = getTotalMinutes(ptDuration);
      if (fromPT > 0) return fromPT;
      // Fallback: timestamp-differanse (kun hvis PT-streng mangler)
      const ms = new Date(arr).getTime() - new Date(dep).getTime();
      const mins = Math.round(ms / 60000);
      return mins > 0 ? mins : 0;
    };
    const outDuration = calcDuration(outbound.duration, outbound.departureTime, outbound.arrivalTime);
    const inDuration = inbound ? calcDuration(inbound.duration, inbound.departureTime, inbound.arrivalTime) : 0;

    if (hasEK) {
      console.log('🔍 EK PARSED DURATION:', {
        id: offer.id,
        outDuration: outDuration + ' minutes (' + Math.round(outDuration / 60) + 'h)',
        inDuration: inDuration + ' minutes (' + Math.round(inDuration / 60) + 'h)',
      });
    }

    // Max duration of single leg for filtering (keep ≤22h or ≤23h check)
    const maxSingleLegDuration = Math.max(outDuration, inDuration);
    // Combined total duration for scoring (prioritize shortest total journey)
    const combinedDuration = outDuration + inDuration;

    if (hasEK && offer.fareType !== 'NEGOTIATED') {
      console.log('⚠️ EK FARE TYPE NOT NEGOTIATED:', {
        id: offer.id,
        fareType: offer.fareType,
        'offer.price keys': Object.keys(offer.price || {}),
        'offer keys (first 20)': Object.keys(offer).slice(0, 20),
      });
    }

    return {
      id: offer.id,
      outbound,
      inbound,
      price: parseFloat(offer.price.grandTotal) / passengerCount,
      personPrice: offer.price.adultPrice != null ? parseFloat(offer.price.adultPrice) : undefined,
      totalPrice: parseFloat(offer.price.grandTotal),
      adultsCount: offer.price.adults ?? passengerCount,
      childrenCount: offer.price.children ?? 0,
      adultPrice: offer.price.adultPrice != null ? parseFloat(offer.price.adultPrice) : undefined,
      childPrice: offer.price.childPrice != null ? parseFloat(offer.price.childPrice) : undefined,
      adultPriceEstimated: offer.price.adultPriceEstimated,
      childPriceEstimated: offer.price.childPriceEstimated,
      currency: offer.price.currency,
      fareType: offer.fareType,
      travelClass: offer.travelClass || 'ECONOMY',
      isRecommended: false,
      rawOffer: offer,
      totalDurationMinutes: maxSingleLegDuration, // Max single leg for filtering
      combinedDurationMinutes: combinedDuration, // Total out+in for scoring
      hasNightFlight: hasProblematicNightFlight(offer, allowNightFlights, nightStart, nightEnd),
      hasInvalidOsloLayover: hasInvalidOsloLayover(offer),
      hasKlmAfMidnightReturn: hasKlmAfMidnightReturn(offer),
      searchDate: searchInfo?.date,
      nightsDiff: searchInfo?.nightsDiff,
    };
  }).filter(Boolean).filter((f: ProcessedFlight) => {
    if (excludeAirlines.length === 0) return true;
    const allCodes = [...f.outbound.airlines, ...(f.inbound?.airlines || [])];
    return !allCodes.some(a => excludeAirlines.includes(a));
  }); // Remove null entries and excluded airlines
}

/**
 * Calculate a quality score for flights (lower is better)
 * Prioritizes: 1) Combined total duration (out+in), 2) Connections, 3) Price
 */
function calculateFlightScore(flight: ProcessedFlight): number {
  // Use COMBINED duration (outbound + inbound) to prioritize shortest total journey
  const durationScore = flight.combinedDurationMinutes || flight.totalDurationMinutes; // Raw minutes
  const stopsScore = (flight.outbound.stops + (flight.inbound?.stops || 0)) * 120; // 2 hours penalty per stop
  const priceScore = flight.price * 0.1; // Price has lower weight
  return durationScore + stopsScore + priceScore;
}

/**
 * Same sort logic as B&B: returns true if `challenger` is better than `current`.
 * PRIORITET 1: NEGOTIATED foretrekkes hvis ≤ toleranse kr dyrere (300 DA / 400 NO)
 * PRIORITET 2: Priser innen 300 kr → korteste kombinert reisetid vinner
 * PRIORITET 3: Ellers → laveste pris vinner
 */
function isBetterBB(challenger: ProcessedFlight, current: ProcessedFlight, language: 'no' | 'da'): boolean {
  const tol = language === 'da' ? 300 : 400;
  const stopTol = language === 'da' ? 1500 : 2000; // Prefer fewer stops if within this amount
  const challNeg = challenger.fareType === 'NEGOTIATED';
  const currNeg  = current.fareType  === 'NEGOTIATED';
  const challStops = challenger.outbound.stops + (challenger.inbound?.stops ?? 0);
  const currStops  = current.outbound.stops  + (current.inbound?.stops  ?? 0);
  // Challenger is NEGOTIATED and within tolerance → challenger wins
  if (challNeg && !currNeg && challenger.price <= current.price + tol) return true;
  // Current is NEGOTIATED and within tolerance → current wins (challenger loses)
  if (!challNeg && currNeg && current.price <= challenger.price + tol) return false;
  // Prefer fewer stops if within stopTol kr AND max leg not more than 2h longer
  const TIME_TOL_MIN = 120; // 2 hours
  if (challStops < currStops && challenger.price <= current.price + stopTol) {
    if (challenger.totalDurationMinutes <= current.totalDurationMinutes + TIME_TOL_MIN) return true;
  }
  if (currStops < challStops && current.price <= challenger.price + stopTol) {
    if (current.totalDurationMinutes <= challenger.totalDurationMinutes + TIME_TOL_MIN) return false;
  }
  // Prices within 300 kr → shortest combined duration wins
  if (Math.abs(challenger.price - current.price) <= 300) {
    const challDur = challenger.combinedDurationMinutes || challenger.totalDurationMinutes;
    const currDur  = current.combinedDurationMinutes  || current.totalDurationMinutes;
    return challDur < currDur;
  }
  // Otherwise cheapest wins
  return challenger.price < current.price;
}

function getFlightItinerarySignature(flight: ProcessedFlight): string {
  const itineraries = flight.rawOffer?.itineraries;
  if (itineraries?.length) {
    return JSON.stringify(itineraries.map(itinerary =>
      itinerary.segments.map(segment => [
        segment.carrierCode,
        segment.number,
        segment.departure.iataCode,
        segment.departure.at,
        segment.arrival.iataCode,
        segment.arrival.at,
      ])
    ));
  }

  return JSON.stringify([flight.outbound, flight.inbound].map(leg => leg && ({
    departure: leg.departure,
    arrival: leg.arrival,
    departureTime: leg.departureTime,
    arrivalTime: leg.arrivalTime,
    stops: leg.stops,
    airlines: leg.airlines,
    segments: leg.segments,
  })));
}

function areSameFlight(left: ProcessedFlight, right: ProcessedFlight): boolean {
  return getFlightItinerarySignature(left) === getFlightItinerarySignature(right);
}

function getSameFlightLabel(
  flight: ProcessedFlight,
  candidates: Array<{ label: string; flight: ProcessedFlight | null }>
): string | undefined {
  return candidates.find(candidate => candidate.flight && areSameFlight(flight, candidate.flight))?.label;
}

/**
 * Filter and categorize flights according to user's exact specifications:
 * ALWAYS returns 3 main categories:
 * 1. Beste og Billigste (≤20h OSL/HAM/CPH eller ≤22h, ingen nattfly)
 * 2. BESTE – korteste reisetid (≤17h OSL/HAM/CPH eller ≤19.5h, ingen nattfly, kun økonomi)
 * 3. BILLIGSTE (≤23h, ingen nattfly)
 *
 * HARD FILTER: Aldri fly over 23 timer
 * HARD FILTER (NO): Oslo-mellomlanding: utreise ≥2t (1 apr–15 okt) / ≥1t44m (16 okt–31 mar); hjemreise alltid ≥2t30m
 */
function hasAtMostOneStopPerLeg(flight: ProcessedFlight): boolean {
  return flight.outbound.stops <= 1 && (flight.inbound?.stops ?? 0) <= 1;
}

function categorizeFlights(
  flights: ProcessedFlight[], 
  t: typeof translations.no,
  departureAirport: string,
  language: 'no' | 'da',
  allowTwoStopBB: boolean = false,
  customMaxBBHours: number | null = null
): {
  bestAndCheapest: ProcessedFlight | null;
  bestQuality: ProcessedFlight | null;
  cheapestExtended: ProcessedFlight | null;
  bestAndCheapestUsesFallback: boolean;
  bestAndCheapestIsBest: boolean;
  bestQualityUsesFallback: boolean;
  cheapestOverlapCategory: "bestAndCheapest" | "bestQuality" | null;
  shortOsloLayoverBestAndCheapest: ProcessedFlight | null;
  shortOsloLayoverBestQuality: ProcessedFlight | null;
} {
  const MAX_BEST_AND_CHEAPEST_HOURS = customMaxBBHours ?? getMaxBestAndCheapestDurationHours(departureAirport);
  const MAX_BEST_QUALITY_HOURS = getMaxBestQualityDurationHours(departureAirport);
  console.log(`🔍 CATEGORIZE: ${flights.length} flights - BestAndCheapest≤${MAX_BEST_AND_CHEAPEST_HOURS}h${customMaxBBHours ? ' (CUSTOM)' : ''}, BestQuality≤${MAX_BEST_QUALITY_HOURS}h, Extended≤23h (${departureAirport})`);
  
  // HARD FILTER: Aldri fly over 23 timer
  let validFlights = flights.filter(f =>
    f.totalDurationMinutes <= MAX_EXTENDED_DURATION_HOURS * 60
  );

  // HARD FILTER (NO only): Oslo-mellomlanding: utreise ≥2t (sommer) / ≥1t44m (vinter); hjemreise alltid ≥2t30m
  // Fly som kun feiler på denne regelen tas vare på (osloBlockedFlights) slik at de kan tilbys som eget forslag i UI.
  let osloBlockedFlights: ProcessedFlight[] = [];
  if (language === 'no') {
    const beforeOsloFilter = validFlights.length;
    osloBlockedFlights = validFlights.filter(f => f.hasInvalidOsloLayover === true);
    validFlights = validFlights.filter(f => f.hasInvalidOsloLayover !== true);
    const removedOslo = beforeOsloFilter - validFlights.length;
    if (removedOslo > 0) {
      console.log(`🇳🇴 Removed ${removedOslo} flights with invalid Oslo layover`);
    }
  }

  console.log(`✅ Valid flights (≤23h): ${validFlights.length}`);
  
  if (validFlights.length === 0) {
    console.warn('⚠️ Ingen fly under 23 timer – viser ingenting');
    return { bestAndCheapest: null, bestQuality: null, cheapestExtended: null, bestAndCheapestUsesFallback: false, bestAndCheapestIsBest: false, bestQualityUsesFallback: false, cheapestOverlapCategory: null, shortOsloLayoverBestAndCheapest: null, shortOsloLayoverBestQuality: null };
  }

  // Felles sorteringsregler for alle 3 kategorier:
  //   PRIORITET 1: NEGOTIATED (pakkefare) foretrekkes hvis den koster ≤ toleranse mer
  //   PRIORITET 2: Hvis priser innen 300 kr → korteste kombinert reisetid vinner
  //   PRIORITET 3: Ellers → billigste vinner
  const PACKAGE_FARE_TOLERANCE = language === 'da' ? 300 : 400;

  const sortedFlights = [...validFlights].sort((a, b) => {
    const isANeg = a.fareType === 'NEGOTIATED';
    const isBNeg = b.fareType === 'NEGOTIATED';
    if (isANeg && !isBNeg && a.price <= b.price + PACKAGE_FARE_TOLERANCE) return -1;
    if (!isANeg && isBNeg && b.price <= a.price + PACKAGE_FARE_TOLERANCE) return 1;
    if (Math.abs(a.price - b.price) <= 300) {
      const aDur = a.combinedDurationMinutes || a.totalDurationMinutes;
      const bDur = b.combinedDurationMinutes || b.totalDurationMinutes;
      return aDur - bDur;
    }
    return a.price - b.price;
  });

  console.log(`✅ BestAndCheapest pool (≤${MAX_BEST_AND_CHEAPEST_HOURS}h, no night): ${sortedFlights.filter(f => f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 && !f.hasNightFlight).length}`);
  console.log(`🌙 Flights with night departures/arrivals: ${validFlights.filter(f => f.hasNightFlight).length}`);
  console.log(`⏱️ Flights over ${MAX_BEST_AND_CHEAPEST_HOURS}h (but under 23h): ${validFlights.filter(f => f.totalDurationMinutes > MAX_BEST_AND_CHEAPEST_HOURS * 60).length}`);

  // 🔍 DIAGNOSTIKK: Vis topp 10 fly med alle relevante felt
  console.log('🔍 TOP 10 SORTED FLIGHTS:');
  sortedFlights.slice(0, 10).forEach((f, i) => {
    const dur = Math.round(f.totalDurationMinutes / 60 * 10) / 10;
    const bbOk = f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 && !f.hasNightFlight;
    const besteOk = f.totalDurationMinutes <= MAX_BEST_QUALITY_HOURS * 60 && !f.hasNightFlight && f.travelClass !== 'BUSINESS' && f.travelClass !== 'FIRST';
    console.log(
      `  [${i}] ${f.price} kr | ${dur}t | ${f.fareType} | class=${f.travelClass} | night=${f.hasNightFlight} | osloInvalid=${f.hasInvalidOsloLayover} | BB_ok=${bbOk} | BESTE_ok=${besteOk} | ${f.outbound?.airlines?.[0] || '?'}`
    );
  });

  // CATEGORY 1: BESTE OG BILLIGSTE: maks ett stopp per flyben som standard.
  // To stopp tillates bare hvis brukeren eksplisitt har valgt det.
  let bestAndCheapestUsesFallback = false;
  const bestAndCheapest = (() => {
    const qualifyingFlights = sortedFlights.filter(f =>
      f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 &&
      !f.hasNightFlight &&
      (allowTwoStopBB || hasAtMostOneStopPerLeg(f))
    );
    const fallbackFlight = qualifyingFlights[0] ?? sortedFlights.find(f => !f.hasNightFlight);
    if (!fallbackFlight) return null;
    bestAndCheapestUsesFallback = qualifyingFlights.length === 0;
    return { ...fallbackFlight, isRecommended: true };
  })();
  const basePrice = bestAndCheapest?.price || 0;
  const baseDuration = bestAndCheapest?.totalDurationMinutes || 0;
  console.log(bestAndCheapest
    ? `✅ B&B valgt: ${bestAndCheapest.price} kr, ${Math.round(baseDuration/60*10)/10}t, class=${bestAndCheapest.travelClass}, ${bestAndCheapest.outbound?.airlines?.[0]}`
    : `❌ Ingen B&B funnet (ingen fly passerer ≤${MAX_BEST_AND_CHEAPEST_HOURS}h + ingen natt)`
  );

  // Fly som ble luket bort KUN pga. for kort Oslo-mellomlanding, men som ellers ville vunnet Beste og billigste
  const shortOsloLayoverBestAndCheapest = (() => {
    if (osloBlockedFlights.length === 0) return null;
    const candidates = osloBlockedFlights.filter(f =>
      f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 &&
      !f.hasNightFlight &&
      (allowTwoStopBB || hasAtMostOneStopPerLeg(f))
    );
    if (candidates.length === 0) return null;
    const topCandidate = [...candidates].sort((a, b) => {
      const isANeg = a.fareType === 'NEGOTIATED';
      const isBNeg = b.fareType === 'NEGOTIATED';
      if (isANeg && !isBNeg && a.price <= b.price + PACKAGE_FARE_TOLERANCE) return -1;
      if (!isANeg && isBNeg && b.price <= a.price + PACKAGE_FARE_TOLERANCE) return 1;
      return a.price - b.price;
    })[0];
    if (!bestAndCheapest || isBetterBB(topCandidate, bestAndCheapest, language)) {
      return topCandidate;
    }
    return null;
  })();

  // CATEGORY 2: BESTE
  // Prefer a better-quality itinerary than B&B, but never repeat its itinerary.
  let bestQuality: ProcessedFlight | null = null;
  let bestAndCheapestIsBest = false;

  // BESTE sorteres etter: 1) Færrest stopp, 2) Korteste reisetid
  const durationSortedFlights = [...validFlights].sort((a, b) => {
    const aStops = a.outbound.stops + (a.inbound?.stops ?? 0);
    const bStops = b.outbound.stops + (b.inbound?.stops ?? 0);
    if (aStops !== bStops) return aStops - bStops;
    const aDur = a.combinedDurationMinutes || a.totalDurationMinutes;
    const bDur = b.combinedDurationMinutes || b.totalDurationMinutes;
    return aDur - bDur;
  });

  const isBestQualityEligible = (flight: ProcessedFlight) =>
    flight.totalDurationMinutes <= MAX_BEST_QUALITY_HOURS * 60 &&
    !flight.hasNightFlight &&
    flight.travelClass !== 'BUSINESS' &&
    flight.travelClass !== 'FIRST';

  const qualityCandidates = durationSortedFlights.filter(f =>
    isBestQualityEligible(f) && (!bestAndCheapest || !areSameFlight(f, bestAndCheapest))
  );
  const qualityFallbackCandidates = durationSortedFlights.filter(f =>
    !f.hasNightFlight &&
    f.travelClass !== 'BUSINESS' &&
    f.travelClass !== 'FIRST' &&
    (!bestAndCheapest || !areSameFlight(f, bestAndCheapest))
  );
  let bestQualityUsesFallback = false;

  if (bestAndCheapest) {
    const baseBBStops = bestAndCheapest.outbound.stops + (bestAndCheapest.inbound?.stops ?? 0);
    const genuinelyBetter = qualityCandidates.find(f => {
      const fStops = f.outbound.stops + (f.inbound?.stops ?? 0);
      // Bedre: færre stopp enn B&B → alltid kvalifisert (uavhengig av reisetid)
      if (fStops < baseBBStops) return true;
      // Samme stopp: kortere MAX-benet (= mer balansert reise) enn B&B
      if (fStops === baseBBStops && f.totalDurationMinutes < baseDuration) return true;
      // Samme stopp + samme max-ben: kortere kombinert reisetid
      if (fStops === baseBBStops && f.totalDurationMinutes === baseDuration &&
          (f.combinedDurationMinutes ?? f.totalDurationMinutes) < (bestAndCheapest!.combinedDurationMinutes ?? baseDuration)) return true;
      return false;
    });
    bestQuality = genuinelyBetter ?? qualityCandidates[0] ?? qualityFallbackCandidates[0] ?? null;
    bestQualityUsesFallback = qualityCandidates.length === 0 && !!bestQuality;
    bestAndCheapestIsBest = isBestQualityEligible(bestAndCheapest) && !genuinelyBetter;
    if (bestAndCheapestIsBest) {
      console.log(`ℹ️ BESTE: B&B er allerede beste (stopp=${baseBBStops}, ${Math.round(baseDuration/60*10)/10}t) – viser neste unike reise som Beste`);
    } else if (bestQuality) {
      console.log(`✅ BESTE valgt: ${bestQuality.price} kr, ${Math.round(bestQuality.totalDurationMinutes/60*10)/10}t, stopp=${bestQuality.outbound.stops + (bestQuality.inbound?.stops ?? 0)} (B&B stopp=${baseBBStops}), class=${bestQuality.travelClass}`);
    } else {
      console.log('⚠️ BESTE: Fant ingen separat reiserute innenfor Beste-kriteriene');
    }
  } else {
    bestQuality = qualityCandidates[0] ?? qualityFallbackCandidates[0] ?? null;
    bestQualityUsesFallback = qualityCandidates.length === 0 && !!bestQuality;
  }

  // Fly som ble luket bort KUN pga. for kort Oslo-mellomlanding, men som ellers ville vunnet Beste
  const shortOsloLayoverBestQuality = (() => {
    if (osloBlockedFlights.length === 0) return null;
    const candidates = osloBlockedFlights.filter(f =>
      f.totalDurationMinutes <= MAX_BEST_QUALITY_HOURS * 60 &&
      !f.hasNightFlight &&
      f.travelClass !== 'BUSINESS' &&
      f.travelClass !== 'FIRST'
    );
    if (candidates.length === 0) return null;
    const topCandidate = [...candidates].sort((a, b) => {
      const aStops = a.outbound.stops + (a.inbound?.stops ?? 0);
      const bStops = b.outbound.stops + (b.inbound?.stops ?? 0);
      if (aStops !== bStops) return aStops - bStops;
      const aDur = a.combinedDurationMinutes || a.totalDurationMinutes;
      const bDur = b.combinedDurationMinutes || b.totalDurationMinutes;
      return aDur - bDur;
    })[0];
    if (!bestQuality) return topCandidate;
    const candStops = topCandidate.outbound.stops + (topCandidate.inbound?.stops ?? 0);
    const bestStops = bestQuality.outbound.stops + (bestQuality.inbound?.stops ?? 0);
    if (candStops < bestStops) return topCandidate;
    if (candStops === bestStops && topCandidate.totalDurationMinutes < bestQuality.totalDurationMinutes) return topCandidate;
    return null;
  })();

  // CATEGORY 3: BILLIGSTE (≤23t, ingen nattfly), distinct from both other categories.
  const priceSortedFlights = validFlights.filter(f =>
    f.totalDurationMinutes <= MAX_EXTENDED_DURATION_HOURS * 60 &&
    !f.hasNightFlight
  ).sort((a, b) => a.price - b.price);
  const cheapestWinner = priceSortedFlights[0] ?? null;
  const cheapestExtended = priceSortedFlights.find(f =>
    (!bestAndCheapest || !areSameFlight(f, bestAndCheapest)) &&
    (!bestQuality || !areSameFlight(f, bestQuality))
  ) ?? null;
  const cheapestOverlapCategory = cheapestWinner && bestAndCheapest && areSameFlight(cheapestWinner, bestAndCheapest)
    ? "bestAndCheapest"
    : cheapestWinner && bestQuality && areSameFlight(cheapestWinner, bestQuality)
      ? "bestQuality"
      : null;

  return {
    bestAndCheapest,
    bestQuality,
    cheapestExtended,
    bestAndCheapestUsesFallback,
    bestAndCheapestIsBest,
    bestQualityUsesFallback,
    cheapestOverlapCategory,
    shortOsloLayoverBestAndCheapest,
    shortOsloLayoverBestQuality,
  };
}

// =============================================================================
// MAIN COMPONENT
// =============================================================================

export default function FlightRobot() {
  // Global state for slides (Zustand)
  const { addFlightSlide, slides } = useTemplateStore();
  // UX helpers: flight slide selection
  const hasFlightSlide = Array.isArray(slides) && slides.some(slide => typeof slide === "object" && slide.type === "flight");
  const selectedFlight = Array.isArray(slides)
    ? (slides.find(slide => typeof slide === "object" && slide.type === "flight") as { data?: any })?.data
    : undefined;
  const { language } = useLanguage();
  const t = translations[language] || translations.no;

  // Default routes based on language
  const defaultDeparture = language === "da" ? "CPH" : "OSL";
  const defaultReturnTo = language === "da" ? "CPH" : "OSL";

  // State
  const [departure, setDeparture] = useState(defaultDeparture);
  const [destination, setDestination] = useState("JRO");
  const [returnFrom, setReturnFrom] = useState("ZNZ");
  const [returnTo, setReturnTo] = useState(defaultReturnTo);
  const [departureDate, setDepartureDate] = useState<Date | undefined>(undefined);
  const [returnDate, setReturnDate] = useState<Date | undefined>(undefined);
  const [departureDateOpen, setDepartureDateOpen] = useState(false);
  const [returnDateOpen, setReturnDateOpen] = useState(false);
  const [departureDateInput, setDepartureDateInput] = useState("");
  const [returnDateInput, setReturnDateInput] = useState("");
  const [passengers, setPassengers] = useState("1");
  const [children, setChildren] = useState("0");
  const [isSearching, setIsSearching] = useState(false);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [farewisePassword, setFarewisePassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  
  // Night flight filter settings
  const [allowNightFlights, setAllowNightFlights] = useState(false);
  const [nightFlightStart, setNightFlightStart] = useState("00:00");
  const [nightFlightEnd, setNightFlightEnd] = useState("05:30");
  const [allowTwoStopBB, setAllowTwoStopBB] = useState(false);
  const [onlyBusinessClass, setOnlyBusinessClass] = useState(false);
  const [useCustomMaxBBHours, setUseCustomMaxBBHours] = useState(false);
  const [customMaxBBHours, setCustomMaxBBHours] = useState<number>(20);

  // Dynamic description based on departure airport (computed after departure state)
  const maxBestAndCheapestHours = useCustomMaxBBHours ? customMaxBBHours : getMaxBestAndCheapestDurationHours(departure || 'OSL');
  const maxBestQualityHours = getMaxBestQualityDurationHours(departure || 'OSL');

  // Sync customMaxBBHours default when departure changes and custom is not active
  React.useEffect(() => {
    if (!useCustomMaxBBHours) {
      setCustomMaxBBHours(getMaxBestAndCheapestDurationHours(departure || 'OSL'));
    }
  }, [departure, useCustomMaxBBHours]);

  // Separate descriptions for each category
  const bestAndCheapestDesc = language === 'da'
    ? `Maks ${maxBestAndCheapestHours}t, ingen natfly (udrejse ${nightFlightStart}-${nightFlightEnd}, hjemrejse 00:00-05:30, KLM/AF fra 01:32)`
    : `Maks ${maxBestAndCheapestHours}t, ingen nattfly (utreise ${nightFlightStart}-${nightFlightEnd}, hjemreise 00:00-05:30, KLM/AF fra 01:32)`;
  
  const bestQualityDesc = language === 'da'
    ? `Maks ${maxBestQualityHours}t, ingen natfly (udrejse ${nightFlightStart}-${nightFlightEnd}, hjemrejse 00:00-05:30, KLM/AF fra 01:32)`
    : `Maks ${maxBestQualityHours}t, ingen nattfly (utreise ${nightFlightStart}-${nightFlightEnd}, hjemreise 00:00-05:30, KLM/AF fra 01:32)`;
  
  const cheapestExtendedDesc = language === 'da'
    ? `Maks 23t, ingen natfly (udrejse 00:00-05:30, hjemrejse 00:00-05:30, KLM/AF fra 01:32)`
    : `Maks 23t, ingen nattfly (utreise 00:00-05:30, hjemreise 00:00-05:30, KLM/AF fra 01:32)`;
  
  const noMainResultsCriteria = language === 'da'
    ? `Ingen flyrejser indenfor hovedkriterier (Beste og billigste: max ${maxBestAndCheapestHours}t, Beste: max ${maxBestQualityHours}t, udrejse 00:00-05:30, hjemrejse 00:00-05:30, KLM/AF fra 01:32)`
    : `Ingen flyreiser innenfor hovedkriterier (Beste og billigste: maks ${maxBestAndCheapestHours}t, Beste: maks ${maxBestQualityHours}t, utreise 00:00-05:30, hjemreise 00:00-05:30, KLM/AF fra 01:32)`;
  const [error, setError] = useState<string | null>(null);

  // Calendar limits - only allow 1 year ahead
  const today = new Date();
  const maxDate = addYears(today, 1);

  // Handle departure date selection - auto open return date starting from same date
  const handleDepartureDateSelect = (date: Date | undefined) => {
    setDepartureDate(date);
    setDepartureDateOpen(false);
    if (date) {
      // Always open return date popover after selecting departure
      // Set return date calendar to start from selected departure date
      setTimeout(() => setReturnDateOpen(true), 100);
    }
  };

  // Format date for API (YYYY-MM-DD)
  const formatDateForApi = (date: Date | undefined): string => {
    if (!date) return "";
    return format(date, "yyyy-MM-dd");
  };

  // Parse DDMM format (e.g., "0510" → Date object for 05.10.2026)
  const parseDDMM = (input: string): Date | null => {
    // Remove any non-digits
    const digits = input.replace(/\D/g, '');
    if (digits.length !== 4) return null;
    
    const day = parseInt(digits.substring(0, 2));
    const month = parseInt(digits.substring(2, 4));
    
    // Validate
    if (day < 1 || day > 31 || month < 1 || month > 12) return null;
    
    // Use current year or next year if month has passed
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    
    // If the month has already passed this year, use next year
    let year = currentYear;
    if (month < currentMonth || (month === currentMonth && day < now.getDate())) {
      year = currentYear + 1;
    }
    
    const date = new Date(year, month - 1, day);
    
    // Validate the date is valid
    if (date.getDate() !== day || date.getMonth() !== month - 1) {
      return null;
    }
    
    return date;
  };

  const departureDateStr = formatDateForApi(departureDate);
  const returnDateStr = formatDateForApi(returnDate);

  // Use date-fns locale for formatting, and DayPicker locale for Calendar
  const dateFnsLocale = language === "da" ? daFns : nbFns;
  const dayPickerLocale: Partial<DayPickerLocale> = language === "da" ? daPicker : nbPicker;

  // Flexible options
  const [flexibleDates, setFlexibleDates] = useState(false);
  const [flexibleNights, setFlexibleNights] = useState(1);
  const [addNights, setAddNights] = useState(false);
  const [addNightsCount, setAddNightsCount] = useState(1);
  const [removeNights, setRemoveNights] = useState(false);
  const [removeNightsCount, setRemoveNightsCount] = useState(1);

  // Preferred airline option - CHANGED TO MULTI-SELECT
  const [usePreferredAirline, setUsePreferredAirline] = useState(false);
  const [selectedAirlines, setSelectedAirlines] = useState<string[]>([]); // Multi-select
  const [excludedAirlines, setExcludedAirlines] = useState<string[]>([]); // Excluded airlines
  const [hasPreferredAirlineResults, setHasPreferredAirlineResults] = useState(false);

  // NEW: Abort controller for cancelling search
  const [abortController, setAbortController] = useState<AbortController | null>(null);

  // Search progress tracking
  const [searchProgress, setSearchProgress] = useState({ current: 0, max: 0 });

  // NEW: Children checkbox state

  // Date interval option
  const [useDateInterval, setUseDateInterval] = useState(false);
  const [earliestDeparture, setEarliestDeparture] = useState<Date | undefined>(undefined);
  const [latestDeparture, setLatestDeparture] = useState<Date | undefined>(undefined);
  const [earliestDateOpen, setEarliestDateOpen] = useState(false);
  const [latestDateOpen, setLatestDateOpen] = useState(false);
  const [earliestDateInput, setEarliestDateInput] = useState("");
  const [latestDateInput, setLatestDateInput] = useState("");
  const [intervalNights, setIntervalNights] = useState(12); // Number of nights for interval search
  const [intervalAlternatives, setIntervalAlternatives] = useState<Array<{
    departureDate: string;
    returnDate: string;
    price: number;
    currency: string;
    airline: string;
    flight: ProcessedFlight;
  }>>([]);
  const [showIntervalAlternatives, setShowIntervalAlternatives] = useState(false);
  const [expandedIntervalIdx, setExpandedIntervalIdx] = useState<number | null>(null);

  // Extended interval search options (checkboxes)
  const [intervalIncludeBeste, setIntervalIncludeBeste] = useState(false);
  const [intervalIncludeBilligste, setIntervalIncludeBilligste] = useState(false);
  const [intervalIncludeAddNights, setIntervalIncludeAddNights] = useState(false);
  const [intervalAddNightsCount, setIntervalAddNightsCount] = useState(1);
  const [intervalIncludeRemoveNights, setIntervalIncludeRemoveNights] = useState(false);
  const [intervalRemoveNightsCount, setIntervalRemoveNightsCount] = useState(1);
  // Interval-specific overrides
  const [intervalAllowNightFlights, setIntervalAllowNightFlights] = useState(false);

  // Extended interval results
  type IntervalCategoryResult = {
    best: ProcessedFlight | null;
    alternatives: Array<{ departureDate: string; returnDate: string; price: number; currency: string; airline: string; flight: ProcessedFlight }>;
  };
  const [intervalBesteResult, setIntervalBesteResult] = useState<IntervalCategoryResult>({ best: null, alternatives: [] });
  const [intervalBilligsteResult, setIntervalBilligsteResult] = useState<IntervalCategoryResult>({ best: null, alternatives: [] });
  const [intervalAddNightsResult, setIntervalAddNightsResult] = useState<IntervalCategoryResult>({ best: null, alternatives: [] });
  const [intervalRemoveNightsResult, setIntervalRemoveNightsResult] = useState<IntervalCategoryResult>({ best: null, alternatives: [] });
  const [showIntervalBesteAlts, setShowIntervalBesteAlts] = useState(false);
  const [showIntervalBilligsteAlts, setShowIntervalBilligsteAlts] = useState(false);
  const [showIntervalAddNightsAlts, setShowIntervalAddNightsAlts] = useState(false);
  const [showIntervalRemoveNightsAlts, setShowIntervalRemoveNightsAlts] = useState(false);
  const [expandedIntervalBesteIdx, setExpandedIntervalBesteIdx] = useState<number | null>(null);
  const [expandedIntervalBilligsteIdx, setExpandedIntervalBilligsteIdx] = useState<number | null>(null);
  const [expandedIntervalAddNightsIdx, setExpandedIntervalAddNightsIdx] = useState<number | null>(null);
  const [expandedIntervalRemoveNightsIdx, setExpandedIntervalRemoveNightsIdx] = useState<number | null>(null);

  // Results - local state per instance (multi-tab support)
  const { savedFlights, addFlight, clearFlights } = useFlightInfo();
  const [mainResults, setMainResults] = useState<MainResults>({ bestAndCheapest: null, cheapest: null });
  const [bestQualityResult, setBestQualityResult] = useState<ProcessedFlight | null>(null);
  const [cheapestExtendedResult, setCheapestExtendedResult] = useState<ProcessedFlight | null>(null);
  const [flexibleResult, setFlexibleResult] = useState<ProcessedFlight | null>(null);
  const [addNightsResult, setAddNightsResult] = useState<ProcessedFlight | null>(null);
  const [removeNightsResult, setRemoveNightsResult] = useState<ProcessedFlight | null>(null);
  const [dateIntervalResult, setDateIntervalResult] = useState<ProcessedFlight | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  // Flagg: Beste og Billigste er allerede den korteste reisen på denne datoen
  const [bestAndCheapestIsBest, setBestAndCheapestIsBest] = useState(false);
  const [bestAndCheapestUsesFallback, setBestAndCheapestUsesFallback] = useState(false);
  const [bestQualityUsesFallback, setBestQualityUsesFallback] = useState(false);
  // Indicates that a cheaper route is already shown in another main category.
  const [cheapestOverlapCategory, setCheapestOverlapCategory] = useState<"bestAndCheapest" | "bestQuality" | null>(null);

  // Fly som ble luket bort kun pga. for kort Oslo-mellomlanding, men som ellers ville vunnet
  const [shortOsloLayoverBestAndCheapest, setShortOsloLayoverBestAndCheapest] = useState<ProcessedFlight | null>(null);
  const [shortOsloLayoverBestQuality, setShortOsloLayoverBestQuality] = useState<ProcessedFlight | null>(null);
  const [showShortOsloBestAndCheapest, setShowShortOsloBestAndCheapest] = useState(false);
  const [showShortOsloBestQuality, setShowShortOsloBestQuality] = useState(false);

  // Preferred airline results (separate state since they're shown alongside regular results)
  const [preferredAirlineResults, setPreferredAirlineResults] = useState<{
    bestAndCheapest: ProcessedFlight | null;
    bestQuality: ProcessedFlight | null;
    cheapestExtended: ProcessedFlight | null;
    flexible: ProcessedFlight | null;
    addNights: ProcessedFlight | null;
    removeNights: ProcessedFlight | null;
    dateInterval: ProcessedFlight | null;
  }>({
    bestAndCheapest: null,
    bestQuality: null,
    cheapestExtended: null,
    flexible: null,
    addNights: null,
    removeNights: null,
    dateInterval: null,
  });

  // No startup reset needed – local state starts fresh per instance

  // Listen for Farewise EK debug data from electron-main
  useEffect(() => {
    const removeEkListener = window.electron?.on?.('farewise:debug-ek', (debugData: any) => {
      console.log('\n🔥 RAW FAREWISE EMIRATES DATA FROM API:');
      console.log('Total EK flights:', debugData.count);
      console.log('First EK flight FULL object:', debugData.firstFlight);
      console.log('Available fields:', debugData.fields);
      console.log('\n📋 Checking fare type fields:');
      console.log('fareType:', debugData.firstFlight?.fareType);
      console.log('priceType:', debugData.firstFlight?.priceType);
      console.log('type:', debugData.firstFlight?.type);
      console.log('price object:', debugData.firstFlight?.price);
      console.log('\n📋 Checking duration fields:');
      if (debugData.firstFlight?.legs?.[0]?.routes?.[0]) {
        const route = debugData.firstFlight.legs[0].routes[0];
        console.log('route.duration:', route.duration);
        console.log('route.elapsedTime:', route.elapsedTime);
        console.log('route object keys:', Object.keys(route));
      }
    });

    // Listen for raw segment debug from v2 API
    const removeSegmentListener = window.electron?.on?.('farewise:debug-segment', (seg: any) => {
      console.log('\n🔍 RAW SEGMENT v2 (alle felter):');
      console.log(JSON.stringify(seg, null, 2));
    });

    // Listen for price field debug from v2 API
    const removePriceListener = window.electron?.on?.('farewise:debug-price', (data: any) => {
      console.log('\n💰 PRIS-FELTER v2 (første recommendation):');
      console.log(JSON.stringify(data, null, 2));
    });

    return () => {
      removeEkListener?.();
      removeSegmentListener?.();
      removePriceListener?.();
    };
  }, []);

  // Listen for Farewise booking debug data
  useEffect(() => {
    const removeListener = window.electron?.on?.('farewise:booking-debug', (debugData: any) => {
      console.log('\n📦 FAREWISE BOOKING DEBUG:');
      console.log('URL:', debugData.url);
      console.log('Datasource:', debugData.datasource);
      console.log('RecommendationId:', debugData.recommendationId);
      console.log('Routes:', debugData.routeCount, '| Segments per route:', debugData.segmentCounts);
      console.log('First segment:', debugData.firstSegment);
      console.log('Body length:', debugData.bodyLength);
    });
    return () => { removeListener?.(); };
  }, []);

  // Reset all state when language changes (NO ↔ DK)
  useEffect(() => {
    console.log(`🌐 Language changed to ${language}, resetting all state...`);
    // Reset dates
    setDepartureDate(undefined);
    setReturnDate(undefined);
    setDepartureDateInput("");
    setReturnDateInput("");
    
    // Reset airports to defaults
    setDeparture(language === "da" ? "CPH" : "OSL");
    setReturnTo(language === "da" ? "CPH" : "OSL");
    setDestination("JRO");
    setReturnFrom("ZNZ");
    
    // Reset airline selection
    setUsePreferredAirline(false);
    setSelectedAirlines([]);
    setExcludedAirlines([]);
    
    // Reset flexible options
    setFlexibleDates(false);
    setAddNights(false);
    setRemoveNights(false);
    setUseDateInterval(false);
    setEarliestDeparture(undefined);
    setLatestDeparture(undefined);
    setEarliestDateInput("");
    setLatestDateInput("");
    setIntervalNights(12);
    setIntervalAlternatives([]);
    setShowIntervalAlternatives(false);
    setExpandedIntervalIdx(null);
    // Reset extended interval results
    setIntervalIncludeBeste(false);
    setIntervalIncludeBilligste(false);
    setIntervalIncludeAddNights(false);
    setIntervalIncludeRemoveNights(false);
    setIntervalAllowNightFlights(false);
    setAllowTwoStopBB(false);
    setIntervalBesteResult({ best: null, alternatives: [] });
    setIntervalBilligsteResult({ best: null, alternatives: [] });
    setIntervalAddNightsResult({ best: null, alternatives: [] });
    setIntervalRemoveNightsResult({ best: null, alternatives: [] });
    
    // Reset all flight results (local state)
    setMainResults({ bestAndCheapest: null, cheapest: null });
    setBestQualityResult(null);
    setCheapestExtendedResult(null);
    setFlexibleResult(null);
    setAddNightsResult(null);
    setRemoveNightsResult(null);
    setDateIntervalResult(null);
    setHasSearched(false);
    clearFlights();
    setPreferredAirlineResults({
      bestAndCheapest: null,
      bestQuality: null,
      cheapestExtended: null,
      flexible: null,
      addNights: null,
      removeNights: null,
      dateInterval: null,
    });
    setHasPreferredAirlineResults(false);
    setBestAndCheapestIsBest(false);
    setBestAndCheapestUsesFallback(false);
    setBestQualityUsesFallback(false);
    setCheapestOverlapCategory(null);
    setShortOsloLayoverBestAndCheapest(null);
    setShortOsloLayoverBestQuality(null);
    setShowShortOsloBestAndCheapest(false);
    setShowShortOsloBestQuality(false);
    setSearchProgress({ current: 0, max: 0 });
    abortController?.abort();
    setAbortController(null);
    setError(null);
  }, [language]); // Runs when language changes

  // Hjelpefunksjon for å konvertere ProcessedFlight til FlightInfo
  function toFlightInfo(flight: ProcessedFlight, title: string): FlightInfo {
    return {
      id: flight.id,
      title,
      price: flight.personPrice,
      currency: flight.currency,
      outbound: {
        departure: flight.outbound.departure,
        arrival: flight.outbound.arrival,
        departureTime: flight.outbound.departureTime,
        arrivalTime: flight.outbound.arrivalTime,
        duration: flight.outbound.duration,
        stops: flight.outbound.stops,
      },
      inbound: flight.inbound
        ? {
            departure: flight.inbound.departure,
            arrival: flight.inbound.arrival,
            departureTime: flight.inbound.departureTime,
            arrivalTime: flight.inbound.arrivalTime,
            duration: flight.inbound.duration,
            stops: flight.inbound.stops,
          }
        : undefined,
      passengers: parseInt(passengers),
    };
  }

  // Nullstill-knapp
  function handleReset() {
    clearFlights();
    // Reset local results
    setMainResults({ bestAndCheapest: null, cheapest: null });
    setBestQualityResult(null);
    setCheapestExtendedResult(null);
    setFlexibleResult(null);
    setAddNightsResult(null);
    setRemoveNightsResult(null);
    setDateIntervalResult(null);
    setHasSearched(false);

    // IATA-koder – tilbake til default
    setDeparture(language === "da" ? "CPH" : "OSL");
    setReturnTo(language === "da" ? "CPH" : "OSL");
    setDestination("JRO");
    setReturnFrom("ZNZ");

    // Datoer
    setDepartureDate(undefined);
    setReturnDate(undefined);
    setDepartureDateInput("");
    setReturnDateInput("");

    // Passasjerer
    setPassengers("1");
    setChildren("0");

    // Nattfly-filter
    setAllowNightFlights(false);
    setNightFlightStart("00:00");
    setNightFlightEnd("05:30");
    setAllowTwoStopBB(false);
    setOnlyBusinessClass(false);
    setUseCustomMaxBBHours(false);
    setCustomMaxBBHours(getMaxBestAndCheapestDurationHours(departure || 'OSL'));

    // Tilvalg: fleksible datoer
    setFlexibleDates(false);
    setFlexibleNights(1);

    // Tilvalg: ekstra netter
    setAddNights(false);
    setAddNightsCount(1);
    setRemoveNights(false);
    setRemoveNightsCount(1);

    // Tilvalg: foretrukket flyselskap
    setUsePreferredAirline(false);
    setSelectedAirlines([]);
    setExcludedAirlines([]);
    setHasPreferredAirlineResults(false);
    setPreferredAirlineResults({
      bestAndCheapest: null,
      bestQuality: null,
      cheapestExtended: null,
      flexible: null,
      addNights: null,
      removeNights: null,
      dateInterval: null,
    });

    // Tilvalg: dato-intervall
    setUseDateInterval(false);
    setEarliestDeparture(undefined);
    setLatestDeparture(undefined);
    setEarliestDateInput("");
    setLatestDateInput("");
    setIntervalNights(12);
    setIntervalAlternatives([]);
    setShowIntervalAlternatives(false);
    setExpandedIntervalIdx(null);
    // Reset extended interval
    setIntervalIncludeBeste(false);
    setIntervalIncludeBilligste(false);
    setIntervalIncludeAddNights(false);
    setIntervalIncludeRemoveNights(false);
    setIntervalAllowNightFlights(false);
    setIntervalBesteResult({ best: null, alternatives: [] });
    setIntervalBilligsteResult({ best: null, alternatives: [] });
    setIntervalAddNightsResult({ best: null, alternatives: [] });
    setIntervalRemoveNightsResult({ best: null, alternatives: [] });

    // BESTE-flagg
    setBestAndCheapestIsBest(false);
    setBestAndCheapestUsesFallback(false);
    setBestQualityUsesFallback(false);
    setCheapestOverlapCategory(null);
    setShortOsloLayoverBestAndCheapest(null);
    setShortOsloLayoverBestQuality(null);
    setShowShortOsloBestAndCheapest(false);
    setShowShortOsloBestQuality(false);

    // Søkefremgang
    setSearchProgress({ current: 0, max: 0 });

    // Avbryt evt. pågående søk
    abortController?.abort();
    setAbortController(null);

    // Feilmelding
    setError(null);
  }

  // Helper function to check if flight includes preferred airline
  function hasPreferredAirline(flight: ProcessedFlight, airlineCode: string): boolean {
    const hasOutbound = flight.outbound.airlines.includes(airlineCode);
    const hasInbound = flight.inbound?.airlines.includes(airlineCode) ?? false;
    const result = hasOutbound || hasInbound;
    
    // Debug logging for EK
    if (airlineCode === 'EK' && result) {
      console.log(`✅ Found ${airlineCode} flight:`, {
        id: flight.id,
        price: flight.price,
        outboundAirlines: flight.outbound.airlines,
        inboundAirlines: flight.inbound?.airlines,
        outboundDuration: flight.outbound.duration,
        hasNightFlight: flight.hasNightFlight
      });
    }
    
    return result;
  }

  // Helper function to find best flight with preferred airline from a list
  function findBestWithPreferredAirline(
    flights: ProcessedFlight[], 
    airlineCode: string,
    sortBy: 'price' | 'quality' = 'price',
    category: 'strict' | 'extended' = 'strict',
    departureAirport: string = departure,
    userLanguage: 'no' | 'da' = language
  ): ProcessedFlight | null {
    // Use appropriate max duration based on sortBy
    const MAX_DURATION_HOURS = sortBy === 'quality' 
      ? getMaxBestQualityDurationHours(departureAirport)  // 17-19.5h for BESTE
      : getMaxBestAndCheapestDurationHours(departureAirport);  // 20-22h for BESTE OG BILLIGSTE
    
    // Filter by airline first
    let filtered = flights.filter(f => hasPreferredAirline(f, airlineCode));
    console.log(`  ${airlineNames[airlineCode]} (${airlineCode}): ${filtered.length} flights found with this airline`);
    
    if (filtered.length === 0) return null;
    
    // Filter by absolute max duration (23 hours for all)
    filtered = filtered.filter(f => f.totalDurationMinutes <= MAX_EXTENDED_DURATION_HOURS * 60);
    
    // Filter Oslo layover (NO only)
    if (userLanguage === 'no') {
      filtered = filtered.filter(f => f.hasInvalidOsloLayover !== true);
    }
    
    if (filtered.length === 0) {
      console.log(`    No flights ≤${MAX_EXTENDED_DURATION_HOURS}h found`);
      return null;
    }
    
    // CRITICAL: ALL categories must filter out night flights (00:00-05:30, KLM/AF: 01:32-05:30)
    filtered = filtered.filter(f => !f.hasNightFlight);
    console.log(`    After night flight filter: ${filtered.length} flights`);
    
    if (filtered.length === 0) {
      console.log(`    No flights without night departures/arrivals`);
      return null;
    }
    
    // For strict categories, also filter by stricter duration limits
    if (category === 'strict') {
      const strictFiltered = filtered.filter(f => 
        f.totalDurationMinutes <= MAX_DURATION_HOURS * 60 &&
        (sortBy !== 'price' || allowTwoStopBB || hasAtMostOneStopPerLeg(f))
      );
      console.log(`    Strict flights (≤${MAX_DURATION_HOURS}h): ${strictFiltered.length}/${filtered.length}`);
      
      // For QUALITY (BESTE) and PRICE (BESTE OG BILLIGSTE): NEVER fall back to extended
      // Both must respect their strict duration limit – return null if no flights qualify
      if (strictFiltered.length === 0) {
        console.log(`    No flights found within ≤${MAX_DURATION_HOURS}h – returning null`);
        return null;
      }
      filtered = strictFiltered;
    }
    // For extended category (BILLIGSTE UTVIDET): already filtered to ≤23h and no night flights
    
    // PRIORITIZE NEGOTIATED (package) FARES
    // Rule: If a NEGOTIATED fare is within 300-400 kr of PUBLIC fare, choose NEGOTIATED
    const PACKAGE_FARE_TOLERANCE = language === 'da' ? 300 : 400;
    
    if (sortBy === 'price') {
      return filtered.reduce((best, current) => {
        // Both NEGOTIATED: compare price
        if (best.fareType === 'NEGOTIATED' && current.fareType === 'NEGOTIATED') {
          return current.price < best.price ? current : best;
        }
        // Both PUBLIC: compare price
        if (best.fareType !== 'NEGOTIATED' && current.fareType !== 'NEGOTIATED') {
          return current.price < best.price ? current : best;
        }
        // One is NEGOTIATED, one is PUBLIC
        if (current.fareType === 'NEGOTIATED') {
          // Current is package: choose if ≤300 kr more expensive than best
          return current.price <= best.price + PACKAGE_FARE_TOLERANCE ? current : best;
        } else {
          // Best is package: keep if ≤300 kr more expensive than current
          return best.price <= current.price + PACKAGE_FARE_TOLERANCE ? best : current;
        }
      });
    } else {
      // For quality: prioritize shorter duration, then fewer stops, then fareType, then price
      return filtered.reduce((best, current) => {
        // First priority: Shorter total duration
        if (current.totalDurationMinutes < best.totalDurationMinutes) return current;
        if (current.totalDurationMinutes > best.totalDurationMinutes) return best;
        
        // Same duration: Prefer fewer stops
        const currentStops = current.outbound.stops + (current.inbound?.stops ?? 0);
        const bestStops = best.outbound.stops + (best.inbound?.stops ?? 0);
        if (currentStops < bestStops) return current;
        if (currentStops > bestStops) return best;
        
        // Same duration and stops: prefer NEGOTIATED if within tolerance
        if (best.fareType === 'NEGOTIATED' && current.fareType !== 'NEGOTIATED') {
          return best.price <= current.price + PACKAGE_FARE_TOLERANCE ? best : current;
        }
        if (current.fareType === 'NEGOTIATED' && best.fareType !== 'NEGOTIATED') {
          return current.price <= best.price + PACKAGE_FARE_TOLERANCE ? current : best;
        }
        // Same fare type or both public: compare price
        return current.price < best.price ? current : best;
      });
    }
  }

  // Update departure and return when language changes
  useEffect(() => {
    setDeparture(language === "da" ? "CPH" : "OSL");
    setReturnTo(language === "da" ? "CPH" : "OSL");
  }, [language]);

  // Options
  const departures = [
    { value: "OSL", label: "Oslo (OSL)" },
    { value: "CPH", label: "København (CPH)" },
    { value: "ARN", label: "Stockholm (ARN)" },
  ];

  const destinations = [
    { value: "JRO", label: "Kilimanjaro (JRO)" },
    { value: "DAR", label: "Dar es Salaam (DAR)" },
    { value: "ZNZ", label: "Zanzibar (ZNZ)" },
  ];

  const returnAirports = [
    { value: "ZNZ", label: "Zanzibar (ZNZ)" },
    { value: "JRO", label: "Kilimanjaro (JRO)" },
    { value: "DAR", label: "Dar es Salaam (DAR)" },
  ];

  const formatDate = (dateStr: string) => formatDateShort(dateStr, language);

// Save flight information as plain text to localStorage
// This will be used to populate placeholders in the "Flyinformation" template slide
function saveToPowerPointSingle(flight: ProcessedFlight, title: string) {
    try {
      // Extract segments from rawOffer
      const segments: any[] = [];
      let outboundSegmentCount = 0;
      const farewiseCarriers = flight.rawOffer?.rawRecommendation?.carriers ?? [];
      const allSegments = flight.rawOffer?.itineraries.flatMap(itinerary => itinerary.segments) ?? [];
      
      if (flight.rawOffer?.itineraries?.[0]?.segments) {
        flight.rawOffer.itineraries[0].segments.forEach((seg: any) => {
          const depDate = new Date(seg.departure.at);
          segments.push({
            date: format(depDate, 'dd.MM.yyyy'),
            from: seg.departure.iataCode,
            to: seg.arrival.iataCode,
            time: `${formatTime(seg.departure.at)}–${formatTime(seg.arrival.at)}`,
            airline: describeSegmentAirline(seg, language === "da" ? "da" : "no", farewiseCarriers, allSegments)
          });
          outboundSegmentCount++;
        });
      }
      
      if (flight.rawOffer?.itineraries?.[1]?.segments) {
        flight.rawOffer.itineraries[1].segments.forEach((seg: any) => {
          const depDate = new Date(seg.departure.at);
          segments.push({
            date: format(depDate, 'dd.MM.yyyy'),
            from: seg.departure.iataCode,
            to: seg.arrival.iataCode,
            time: `${formatTime(seg.departure.at)}–${formatTime(seg.arrival.at)}`,
            airline: describeSegmentAirline(seg, language === "da" ? "da" : "no", farewiseCarriers, allSegments)
          });
        });
      }

      const flightData: any = {
        period: departureDateStr && returnDateStr ? `${format(new Date(departureDateStr), "dd.MM.yyyy")} - ${format(new Date(returnDateStr), "dd.MM.yyyy")}` : '',
        passengers: passengers,
        flights: []
      };
      flightData.flights.push({
        title,
        price: [flight.personPrice == null ? "" : `${flight.personPrice} ${flight.currency}`, ...priceEstimateExplanations(flight, language === "da" ? "da" : "no")].filter(Boolean).join(" — "),
        segments,
        outboundSegmentCount,
      });
      
      // Add flight slide to global store instead of localStorage
      // This makes it show up in "Valgte slides" in Bygg Reiseprogram
      addFlightSlide(flightData, language);
      
      toast.success(
        language === "no" 
          ? "Flyinformasjon lagt til! Se under 'Valgte slides' i Bygg reiseprogram." 
          : "Flyinformation tilføjet! Se under 'Valgte slides' i Byg rejseprogram."
      );
    } catch (error) {
      console.error("Flight save error:", error);
      toast.error(language === "no" ? "Feil ved lagring" : "Fejl ved gemning");
    }
  }

  async function handleFarewiseBooking(flight: ProcessedFlight, bookingData: any) {
    try {
      const rawRec = flight.rawOffer?.rawRecommendation;
      if (!rawRec) {
        toast.error(
          language === "no"
            ? "Booking ikke tilgjengelig – ingen Farewise-data på dette tilbudet."
            : "Booking ikke tilgængeligt – ingen Farewise-data på dette tilbud."
        );
        return;
      }

      const datasource = extractDataSource(rawRec);
      const recommendationId: string = rawRec.id || "";

      if (!datasource) {
        toast.error(
          language === "no"
            ? "Booking feilet – mangler datasource."
            : "Booking fejlede – mangler datasource."
        );
        return;
      }

      // Create reservation with full passenger details from the modal
      toast.info(language === "no" ? "Oppretter reservasjon..." : "Opretter reservation...");
      const adults = bookingData.passengers.filter((p: any) => p.type === 0).length;
      const children = bookingData.passengers.filter((p: any) => p.type === 1).length;
      const { pnr, datasource: ds } = await createReservation(
        datasource,
        recommendationId,
        [],
        adults,
        children,
        language,
        rawRec,
        bookingData.passengers,
        bookingData.contacts
      );

      // Step 3: Open booking URL
      await openFarewiseBooking(pnr, ds, language);
      toast.success(
        language === "no"
          ? "Reservasjonen er opprettet – Farewise åpnes i nettleseren."
          : "Reservationen er oprettet – Farewise åbnes i browseren."
      );
    } catch (err: any) {
      console.error("Farewise booking error:", err);
      const errMsg = err?.message || String(err);
      toast.error(
        language === "no"
          ? `Farewise-booking feilet: ${errMsg.substring(0, 200)}`
          : `Farewise-booking fejlede: ${errMsg.substring(0, 200)}`
      );
    }
  }

  // Old: Export all main results
  function saveToPowerPoint() {
    if (!mainResults.bestAndCheapest && !bestQualityResult && !cheapestExtendedResult) {
      toast.error(language === "no" ? "Ingen flyreiser å lagre" : "Ingen flyrejser at gemme");
      return;
    }
    try {
      const flightData: any = {
        period: departureDateStr && returnDateStr ? `${format(new Date(departureDateStr), "dd.MM.yyyy")} - ${format(new Date(returnDateStr), "dd.MM.yyyy")}` : '',
        passengers: passengers,
        flights: []
      };
      const addFlightInfo = (flight: ProcessedFlight, title: string) => {
        flightData.flights.push({
          title,
          price: [flight.personPrice == null ? "" : `${flight.personPrice} ${flight.currency}`, ...priceEstimateExplanations(flight, language === "da" ? "da" : "no")].filter(Boolean).join(" — "),
          outbound: {
            route: `${flight.outbound.departure} → ${flight.outbound.arrival}`,
            departure: `${formatTime(flight.outbound.departureTime)} (${formatDate(flight.outbound.departureTime)})`,
            arrival: `${formatTime(flight.outbound.arrivalTime)} (${formatDate(flight.outbound.arrivalTime)})`,
            duration: formatDuration(flight.outbound.duration),
            stops: flight.outbound.stops === 0 ? 'Direkte' : `${flight.outbound.stops}`
          },
          inbound: flight.inbound ? {
            route: `${flight.inbound.departure} → ${flight.inbound.arrival}`,
            departure: `${formatTime(flight.inbound.departureTime)} (${formatDate(flight.inbound.departureTime)})`,
            arrival: `${formatTime(flight.inbound.arrivalTime)} (${formatDate(flight.inbound.arrivalTime)})`,
            duration: formatDuration(flight.inbound.duration),
            stops: flight.inbound.stops === 0 ? 'Direkte' : `${flight.inbound.stops}`
          } : null
        });
      };
      if (mainResults.bestAndCheapest) {
        addFlightInfo(mainResults.bestAndCheapest, t.bestAndCheapest);
      }
      if (bestQualityResult) {
        addFlightInfo(bestQualityResult, t.beste);
      }
      if (cheapestExtendedResult) {
        addFlightInfo(cheapestExtendedResult, t.cheapest);
      }
      localStorage.setItem('flyinformasjon-data', JSON.stringify(flightData));
      localStorage.setItem('flyinformasjon-ready', 'true');
      toast.success(language === "no" ? "Flyinformasjon lagret! Gå til 'Bygg reiseprogram' og inkluder 'Flyinformasjon' i presentasjonen." : "Flyinformation gemt! Gå til 'Byg rejseprogram' og inkluder 'Flyinformation' i præsentationen.");
    } catch (error) {
      console.error("Flight save error:", error);
      toast.error(language === "no" ? "Feil ved lagring" : "Fejl ved gemning");
    }
  }

  // Search API call - handles both round-trip and open-jaw (different return airport)
  async function searchFlightsApi(
    dep: string,
    dest: string,
    retFrom: string,
    retTo: string,
    depDate: string,
    retDate: string,
    pax: number,
    currency: string
  ): Promise<FlightOffer[]> {
    const isOpenJaw = retFrom !== dest || retTo !== dep;
    
    const response = await searchFlights({
      originLocationCode: dep,
      destinationLocationCode: dest,
      departureDate: depDate,
      returnDate: retDate,
      returnOriginCode: isOpenJaw ? retFrom : undefined,
      returnDestinationCode: isOpenJaw ? retTo : undefined,
      adults: pax,
      children: parseInt(children) || 0, // Send faktisk antall barn til Farewise (var tidligere alltid 0)
      currencyCode: currency,
      max: 50,
      language, // Send språk til Farewise API
    });
    
    // Håndter både Amadeus {data: [...]} og Farewise [...] format
    if (Array.isArray(response)) {
      return response; // Farewise format
    } else if (response && Array.isArray((response as any).data)) {
      return (response as any).data; // Amadeus format
    }
    return [];
  }

  // Cancel search handler
  function handleCancelSearch() {
    if (abortController) {
      console.log('🛑 Cancelling search...');
      abortController.abort();
      setAbortController(null);
      setIsSearching(false);
      setSearchProgress({ current: 0, max: 0 });
      toast.info(language === "no" ? "Søket ble avbrutt" : "Søgningen blev afbrudt");
    }
  }

  // Main search handler
  async function handleSearch() {
    // Valider felt: datointervall trenger intervall-datoer, hovedsøk trenger hoveddatoer
    if (useDateInterval) {
      if (!departure || !earliestDeparture || !latestDeparture) {
        toast.error(t.fillFields);
        return;
      }
    } else {
      if (!departure || !departureDateStr || !returnDateStr) {
        toast.error(t.fillFields);
        return;
      }
    }

    if (language === "no") {
      try {
        const hasPassword: boolean = await window.electron.invoke("farewise:hasNoPassword");
        if (!hasPassword) {
          setPasswordDialogOpen(true);
          return;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    // Kan kjøre hovedsøk hvis hoveddatoer er fylt ut
    const hasMainDates = !!(departureDateStr && returnDateStr);

    // Create new abort controller for this search
    const newAbortController = new AbortController();
    const signal = newAbortController.signal;
    setAbortController(newAbortController);

    // Calculate max expected results based on enabled options
    let maxResults = 0;
    // Hovedsøk-resultater (hvis hoveddatoer finnes)
    if (!useDateInterval || hasMainDates) {
      maxResults += 3; // 3 main categories always
      if (flexibleDates) maxResults += 1;
      if (addNights) maxResults += 1;
      if (removeNights) maxResults += 1;
      if (usePreferredAirline && selectedAirlines.length > 0) {
        maxResults += 3;
      }
    }
    // Intervall-resultater
    if (useDateInterval) {
      maxResults += 1; // B&B interval
      if (intervalIncludeBeste) maxResults += 1;
      if (intervalIncludeBilligste) maxResults += 1;
      if (intervalIncludeAddNights) maxResults += 1;
      if (intervalIncludeRemoveNights) maxResults += 1;
    }
    maxResults = Math.min(maxResults, 15);
    
    setSearchProgress({ current: 0, max: maxResults });
    setIsSearching(true);
    setError(null);
    setHasSearched(true);
    
    // Clear all previous results before starting new search
    clearFlights();
    setMainResults({ bestAndCheapest: null, cheapest: null });
    setBestQualityResult(null);
    setBestAndCheapestIsBest(false);
    setBestAndCheapestUsesFallback(false);
    setBestQualityUsesFallback(false);
    setCheapestOverlapCategory(null);
    setShortOsloLayoverBestAndCheapest(null);
    setShortOsloLayoverBestQuality(null);
    setShowShortOsloBestAndCheapest(false);
    setShowShortOsloBestQuality(false);
    setCheapestExtendedResult(null);
    setFlexibleResult(null);
    setAddNightsResult(null);
    setRemoveNightsResult(null);
    setDateIntervalResult(null);
    // Clear extended interval results
    setIntervalBesteResult({ best: null, alternatives: [] });
    setIntervalBilligsteResult({ best: null, alternatives: [] });
    setIntervalAddNightsResult({ best: null, alternatives: [] });
    setIntervalRemoveNightsResult({ best: null, alternatives: [] });

    const currency = language === "da" ? "DKK" : "NOK";
    const pax = parseInt(passengers);

    try {
      // Hopp over hovedsøk kun hvis hoveddatoer mangler
      const skipMainSearch = useDateInterval && !hasMainDates;

      // Deklareres utenfor blokken slik at toast og interval-søk kan bruke dem
      let basePrice = Infinity;
      let categories: ReturnType<typeof categorizeFlights> | null = null;
      let intervalFound = false;

      if (!skipMainSearch) {
      // 1. MAIN SEARCH - Always runs, always shows 3 categories
      console.log('🔍 SEARCH START:', { departure, destination, returnFrom, returnTo, departureDateStr, returnDateStr, pax, currency });
      const mainOffers = await searchFlightsApi(departure, destination, returnFrom, returnTo, departureDateStr, returnDateStr, pax, currency);
      console.log('📡 API RESPONSE:', mainOffers.length, 'offers received');
      const processedFlights = processFlightOffers(mainOffers, undefined, pax, allowNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);
      console.log('⚙️ PROCESSED:', processedFlights.length, 'flights after processing');
      categories = categorizeFlights(processedFlights, t, departure, language, allowTwoStopBB, useCustomMaxBBHours ? customMaxBBHours : null);

      if (signal.aborted) return;
      // Set all 3 mandatory categories
      setMainResults({ bestAndCheapest: categories.bestAndCheapest, cheapest: null });
      setBestQualityResult(categories.bestQuality);
      setBestAndCheapestIsBest(categories.bestAndCheapestIsBest);
      setBestAndCheapestUsesFallback(categories.bestAndCheapestUsesFallback);
      setBestQualityUsesFallback(categories.bestQualityUsesFallback);
      setCheapestOverlapCategory(categories.cheapestOverlapCategory);
      setShortOsloLayoverBestAndCheapest(categories.shortOsloLayoverBestAndCheapest);
      setShortOsloLayoverBestQuality(categories.shortOsloLayoverBestQuality);
      setCheapestExtendedResult(categories.cheapestExtended);
      
      let foundCount = 0;
      if (categories.bestAndCheapest) {
        addFlight(toFlightInfo(categories.bestAndCheapest, t.bestAndCheapest));
        foundCount++;
        setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
      }
      if (categories.bestQuality) {
        addFlight(toFlightInfo(categories.bestQuality, t.beste));
        foundCount++;
        setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
      }
      if (categories.cheapestExtended) {
        addFlight(toFlightInfo(categories.cheapestExtended, t.cheapest));
        foundCount++;
        setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
      }
      // Note: Extra search results (flexible dates, add/remove nights, intervals) are added
      // directly via addFlight() in their respective search functions below

      basePrice = categories.bestAndCheapest?.price || Infinity;

      // 1.5. PREFERRED AIRLINE SEARCH - Find best alternatives with selected airlines
      if (usePreferredAirline && selectedAirlines.length > 0) {
        console.log('✈️ SELECTED AIRLINES:', selectedAirlines.map(code => `${airlineNames[code]} (${code})`).join(', '));
        console.log('Total processed flights:', processedFlights.length);
        
        // Log all unique airlines in results for debugging
        const allAirlines = new Set<string>();
        processedFlights.forEach(f => {
          f.outbound.airlines.forEach(a => allAirlines.add(a));
          f.inbound?.airlines.forEach(a => allAirlines.add(a));
        });
        console.log('Airlines available in results (IATA codes):', Array.from(allAirlines).map(code => `${airlineNames[code] || code} (${code})`).join(', '));
        
        let hasAnyPreferredResults = false;
        const preferredResults: typeof preferredAirlineResults = {
          bestAndCheapest: null,
          bestQuality: null,
          cheapestExtended: null,
          flexible: null,
          addNights: null,
          removeNights: null,
          dateInterval: null,
        };

        // Find best alternatives for each selected airline
        for (const airlineCode of selectedAirlines) {
          const airlineName = airlineNames[airlineCode];
          console.log(`\n🔍 Searching for ${airlineName} (${airlineCode})...`);
          
          // Apply same constraints as main categories
          const preferredBestAndCheapest = findBestWithPreferredAirline(processedFlights, airlineCode, 'price', 'strict');
          const preferredBestQuality = findBestWithPreferredAirline(processedFlights, airlineCode, 'quality', 'strict');
          const preferredCheapestExtended = findBestWithPreferredAirline(processedFlights, airlineCode, 'price', 'extended');
          
          console.log(`Found with ${airlineName}:`, {
            bestAndCheapest: preferredBestAndCheapest ? `YES (${preferredBestAndCheapest.price} kr, ${Math.round(preferredBestAndCheapest.totalDurationMinutes / 60)}h)` : 'NO',
            bestQuality: preferredBestQuality ? `YES (${preferredBestQuality.price} kr, ${Math.round(preferredBestQuality.totalDurationMinutes / 60)}h)` : 'NO',
            cheapestExtended: preferredCheapestExtended ? `YES (${preferredCheapestExtended.price} kr, ${Math.round(preferredCheapestExtended.totalDurationMinutes / 60)}h)` : 'NO'
          });

          // Always add to flight info if they exist (even if same as main results)
          if (preferredBestAndCheapest) {
            console.log(`Adding ${airlineName} bestAndCheapest to flight info`);
            addFlight(toFlightInfo(preferredBestAndCheapest, `${airlineName} - ${t.bestAndCheapest}`));
            hasAnyPreferredResults = true;
            if (!preferredResults.bestAndCheapest) {
              setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
            }
          }
          if (preferredBestQuality) {
            console.log(`Adding ${airlineName} bestQuality to flight info`);
            addFlight(toFlightInfo(preferredBestQuality, `${airlineName} - ${t.beste}`));
            hasAnyPreferredResults = true;
            if (!preferredResults.bestQuality) {
              setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
            }
          }
          if (preferredCheapestExtended) {
            console.log(`Adding ${airlineName} cheapestExtended to flight info`);
            addFlight(toFlightInfo(preferredCheapestExtended, `${airlineName} - ${t.cheapest}`));
            hasAnyPreferredResults = true;
            if (!preferredResults.cheapestExtended) {
              setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
            }
          }

          // Keep track of overall best preferred results (for display purposes)
          if (preferredBestAndCheapest && (!preferredResults.bestAndCheapest || preferredBestAndCheapest.price < preferredResults.bestAndCheapest.price)) {
            preferredResults.bestAndCheapest = { ...preferredBestAndCheapest, recommendReason: `${airlineName} - ${t.bestAndCheapest}` };
          }
          if (preferredBestQuality && (!preferredResults.bestQuality || preferredBestQuality.totalDurationMinutes < preferredResults.bestQuality.totalDurationMinutes)) {
            preferredResults.bestQuality = { ...preferredBestQuality, recommendReason: `${airlineName} - ${t.beste}` };
          }
          if (preferredCheapestExtended && (!preferredResults.cheapestExtended || preferredCheapestExtended.price < preferredResults.cheapestExtended.price)) {
            preferredResults.cheapestExtended = { ...preferredCheapestExtended, recommendReason: `${airlineName} - ${t.cheapest}` };
          }
        }
        
        setPreferredAirlineResults(preferredResults);
        setHasPreferredAirlineResults(hasAnyPreferredResults);
        console.log('Has any preferred results:', hasAnyPreferredResults);
      }

      // 2. FLEXIBLE DATES SEARCH (±X days, same number of nights) - Sequential to avoid rate limiting
      // FOLLOWS "BESTE OG BILLIGSTE" CRITERIA
      if (flexibleDates && flexibleNights > 0) {
        const MAX_BEST_AND_CHEAPEST_HOURS = getMaxBestAndCheapestDurationHours(departure);
        let bestFlex: ProcessedFlight | null = null;
        const allFlexFlights: ProcessedFlight[] = []; // Collect all flights for preferred airline search

        // Search ALL date variations to find BEST option using SCORE (not just price!)
        for (let i = -flexibleNights; i <= flexibleNights; i++) {
          if (i === 0) continue;
          const newDepDate = addDays(departureDateStr, i);
          const newRetDate = addDays(returnDateStr, i);

          try {
            const offers = await searchFlightsApi(departure, destination, returnFrom, returnTo, newDepDate, newRetDate, pax, currency);
            const processed = processFlightOffers(offers, { date: newDepDate, nightsDiff: 0 }, pax, allowNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);
            // Use BESTE OG BILLIGSTE criteria: Max 21-23h, no night flights
            let valid = processed.filter(f =>
              f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 &&
              !f.hasNightFlight &&
              (allowTwoStopBB || hasAtMostOneStopPerLeg(f))
            );
            
            // Filter Oslo layover (NO only)
            if (language === 'no') {
              valid = valid.filter(f => f.hasInvalidOsloLayover !== true);
            }

            allFlexFlights.push(...valid); // Store for preferred airline search

            // Find BEST AND CHEAPEST using same sort as B&B
            for (const flight of valid) {
              if (!bestFlex || isBetterBB(flight, bestFlex, language)) {
                bestFlex = { ...flight, searchDate: newDepDate };
              }
            }
          } catch (err) {
            console.log(`Flex search for ${newDepDate} failed:`, err);
          }
          if (signal.aborted) break;
        }

        // ALWAYS show the best flexible option (by score) - even if more expensive!
        // User wants to see the result if the checkbox is enabled
        if (signal.aborted) return;
        if (bestFlex) {
          setFlexibleResult({ ...bestFlex, recommendReason: t.cheaperFlexible });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        }
        
        // Find best flexible option for each selected airline
        if (usePreferredAirline && selectedAirlines.length > 0 && allFlexFlights.length > 0) {
          for (const airlineCode of selectedAirlines) {
            const airlineName = airlineNames[airlineCode];
            const preferredFlexFlights = allFlexFlights.filter(f => hasPreferredAirline(f, airlineCode));
            
            if (preferredFlexFlights.length > 0) {
              const preferredFlex = preferredFlexFlights.reduce((best, current) => 
                current.price < best.price ? current : best
              );
              
              if (preferredFlex.price < basePrice) {
                setPreferredAirlineResults(prev => ({
                  ...prev,
                  flexible: preferredFlex.price < (prev.flexible?.price || Infinity) 
                    ? { ...preferredFlex, recommendReason: `${airlineName} - ${t.cheaperFlexible}` }
                    : prev.flexible
                }));
                setHasPreferredAirlineResults(true);
                addFlight(toFlightInfo(preferredFlex, `${airlineName} - ${t.cheaperFlexible}`));
                setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
              }
            }
          }
        }
      }

      // 3A. ADD NIGHTS SEARCH (extend trip if cheaper)
      // FOLLOWS "BESTE OG BILLIGSTE" CRITERIA
      console.log('🔍 ADD NIGHTS CHECK:', { addNights, addNightsCount, willRun: addNights && addNightsCount > 0 });
      if (addNights && addNightsCount > 0) {
        const MAX_BEST_AND_CHEAPEST_HOURS = getMaxBestAndCheapestDurationHours(departure);
        let bestAdd: ProcessedFlight | null = null;
        const allAddFlights: ProcessedFlight[] = []; // Collect all flights for preferred airline search

        // Search ALL variations (1, 2, 3, ... addNightsCount) to find the BEST option using SCORE (not just price!)
        for (let i = 1; i <= addNightsCount; i++) {
          const newRetDate = addDays(returnDateStr, i);
          console.log(`  📅 Searching +${i} nights, new return date: ${newRetDate}`);

          try {
            const offers = await searchFlightsApi(departure, destination, returnFrom, returnTo, departureDateStr, newRetDate, pax, currency);
            const processed = processFlightOffers(offers, { date: departureDateStr, nightsDiff: i }, pax, allowNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);
            console.log(`  ✈️ Found ${processed.length} processed flights for +${i} nights`);
            
            // Use BESTE OG BILLIGSTE criteria: Max 21-23h, no night flights
            let valid = processed.filter(f =>
              f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 &&
              !f.hasNightFlight &&
              (allowTwoStopBB || hasAtMostOneStopPerLeg(f))
            );
            console.log(`  ✅ After filters: ${valid.length} valid flights (≤${MAX_BEST_AND_CHEAPEST_HOURS}h, no night flights)`);
            
            // Filter Oslo layover (NO only)
            if (language === 'no') {
              valid = valid.filter(f => f.hasInvalidOsloLayover !== true);
              console.log(`  🇳🇴 After Oslo filter: ${valid.length} valid flights`);
            }

            allAddFlights.push(...valid); // Store for preferred airline search

            // Find BEST AND CHEAPEST using same sort as B&B
            for (const flight of valid) {
              flight.nightsDiff = i; // Tag with number of extra nights
              if (!bestAdd || isBetterBB(flight, bestAdd, language)) {
                bestAdd = flight;
                console.log(`  🏆 New best add nights flight: +${i} nights, price: ${flight.price}`);
              }
            }
          } catch (err) {
            console.log(`❌ Add nights search for ${newRetDate} failed:`, err);
          }
          if (signal.aborted) break;
        }

        // ALWAYS show the best option (by score) - even if more expensive!
        // User wants to see the result if the checkbox is enabled
        if (signal.aborted) return;
        if (bestAdd) {
          console.log('✅ Setting addNightsResult:', { nightsDiff: bestAdd.nightsDiff, price: bestAdd.price });
          setAddNightsResult({ ...bestAdd, recommendReason: t.cheaperExtended });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        } else {
          console.log('⚠️ No valid add nights results found');
        }
        
        // Find best add nights option for each selected airline
        if (usePreferredAirline && selectedAirlines.length > 0 && allAddFlights.length > 0) {
          for (const airlineCode of selectedAirlines) {
            const airlineName = airlineNames[airlineCode];
            const preferredAddFlights = allAddFlights.filter(f => hasPreferredAirline(f, airlineCode));
            
            if (preferredAddFlights.length > 0) {
              const preferredAdd = preferredAddFlights.reduce((best, current) => 
                current.price < best.price ? current : best
              );
              
              if (preferredAdd.price < basePrice) {
                setPreferredAirlineResults(prev => ({
                  ...prev,
                  addNights: preferredAdd.price < (prev.addNights?.price || Infinity)
                    ? { ...preferredAdd, recommendReason: `${airlineName} - ${t.cheaperExtended}` }
                    : prev.addNights
                }));
                setHasPreferredAirlineResults(true);
                addFlight(toFlightInfo(preferredAdd, `${airlineName} - ${t.cheaperExtended}`));
                setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
              }
            }
          }
        }
      }

      // 3B. REMOVE NIGHTS SEARCH (shorten trip if cheaper)
      // FOLLOWS "BESTE OG BILLIGSTE" CRITERIA
      console.log('🔍 REMOVE NIGHTS CHECK:', { removeNights, removeNightsCount, willRun: removeNights && removeNightsCount > 0 });
      if (removeNights && removeNightsCount > 0) {
        const MAX_BEST_AND_CHEAPEST_HOURS = getMaxBestAndCheapestDurationHours(departure);
        let bestRemove: ProcessedFlight | null = null;
        const allRemoveFlights: ProcessedFlight[] = []; // Collect all flights for preferred airline search

        // Search ALL variations (-1, -2, -3, ... -removeNightsCount) to find the BEST option using SCORE (not just price!)
        for (let i = 1; i <= removeNightsCount; i++) {
          const newRetDate = addDays(returnDateStr, -i);
          console.log(`  📅 Searching -${i} nights, new return date: ${newRetDate}`);

          try {
            const offers = await searchFlightsApi(departure, destination, returnFrom, returnTo, departureDateStr, newRetDate, pax, currency);
            const processed = processFlightOffers(offers, { date: departureDateStr, nightsDiff: -i }, pax, allowNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);
            console.log(`  ✈️ Found ${processed.length} processed flights for -${i} nights`);
            
            // Use BESTE OG BILLIGSTE criteria: Max 21-23h, no night flights
            let valid = processed.filter(f =>
              f.totalDurationMinutes <= MAX_BEST_AND_CHEAPEST_HOURS * 60 &&
              !f.hasNightFlight &&
              (allowTwoStopBB || hasAtMostOneStopPerLeg(f))
            );
            console.log(`  ✅ After filters: ${valid.length} valid flights (≤${MAX_BEST_AND_CHEAPEST_HOURS}h, no night flights)`);
            
            // Filter Oslo layover (NO only)
            if (language === 'no') {
              valid = valid.filter(f => f.hasInvalidOsloLayover !== true);
              console.log(`  🇳🇴 After Oslo filter: ${valid.length} valid flights`);
            }

            allRemoveFlights.push(...valid); // Store for preferred airline search

            // Find BEST AND CHEAPEST using same sort as B&B
            for (const flight of valid) {
              flight.nightsDiff = -i; // Tag with number of removed nights (negative)
              if (!bestRemove || isBetterBB(flight, bestRemove, language)) {
                bestRemove = flight;
                console.log(`  🏆 New best remove nights flight: -${i} nights, price: ${flight.price}`);
              }
            }
          } catch (err) {
            console.log(`❌ Remove nights search for ${newRetDate} failed:`, err);
          }
          if (signal.aborted) break;
        }

        // ALWAYS show the best option (by score) - even if more expensive!
        // User wants to see the result if the checkbox is enabled
        if (signal.aborted) return;
        if (bestRemove) {
          console.log('✅ Setting removeNightsResult:', { nightsDiff: bestRemove.nightsDiff, price: bestRemove.price });
          setRemoveNightsResult({ ...bestRemove, recommendReason: t.cheaperExtended });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        } else {
          console.log('⚠️ No valid remove nights results found');
        }
        
        // Find best remove nights option for each selected airline
        if (usePreferredAirline && selectedAirlines.length > 0 && allRemoveFlights.length > 0) {
          for (const airlineCode of selectedAirlines) {
            const airlineName = airlineNames[airlineCode];
            const preferredRemoveFlights = allRemoveFlights.filter(f => hasPreferredAirline(f, airlineCode));
            
            if (preferredRemoveFlights.length > 0) {
              const preferredRemove = preferredRemoveFlights.reduce((best, current) => 
                current.price < best.price ? current : best
              );
              
              if (preferredRemove.price < basePrice) {
                setPreferredAirlineResults(prev => ({
                  ...prev,
                  removeNights: preferredRemove.price < (prev.removeNights?.price || Infinity)
                    ? { ...preferredRemove, recommendReason: `${airlineName} - ${t.cheaperExtended}` }
                    : prev.removeNights
                }));
                setHasPreferredAirlineResults(true);
                addFlight(toFlightInfo(preferredRemove, `${airlineName} - ${t.cheaperExtended}`));
                setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
              }
            }
          }
        }
      }

      } // end if (!skipMainSearch)

      // 4. DATE INTERVAL SEARCH (search all dates in range with user-specified number of nights)
      // FOLLOWS "BESTE OG BILLIGSTE" CRITERIA + optional extra categories
      if (useDateInterval && earliestDeparture && latestDeparture) {
        console.log('📅 INTERVAL SEARCH START:', { departure, destination, returnFrom, returnTo, earliestDeparture: format(new Date(earliestDeparture), 'yyyy-MM-dd'), latestDeparture: format(new Date(latestDeparture), 'yyyy-MM-dd'), intervalNights, pax, currency });
        const MAX_BEST_AND_CHEAPEST_HOURS = useCustomMaxBBHours ? customMaxBBHours : getMaxBestAndCheapestDurationHours(departure);
        const tripNights = intervalNights; // Use user-selected number of nights
        let bestInterval: ProcessedFlight | null = null;
        const allIntervalFlights: ProcessedFlight[] = []; // Collect all flights for preferred airline search
        const allValidResults: Array<{
          departureDate: string;
          returnDate: string;
          price: number;
          currency: string;
          airline: string;
          flight: ProcessedFlight;
        }> = []; // Store all results for alternatives

        // Extended category collectors
        let bestBesteInterval: ProcessedFlight | null = null;
        const allBesteResults: typeof allValidResults = [];
        let bestBilligsteInterval: ProcessedFlight | null = null;
        const allBilligsteResults: typeof allValidResults = [];
        let bestAddNightsInterval: ProcessedFlight | null = null;
        const allAddNightsResults: typeof allValidResults = [];
        let bestRemoveNightsInterval: ProcessedFlight | null = null;
        const allRemoveNightsResults: typeof allValidResults = [];

        // Calculate number of days in the interval
        const startDate = new Date(earliestDeparture);
        const endDate = new Date(latestDeparture);
        const daysDiff = Math.round((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));

        // Search ALL dates in interval to find BEST option using SCORE (not just price!)
        const intNightFlights = intervalAllowNightFlights || allowNightFlights;
        for (let i = 0; i <= daysDiff; i++) {
          const searchDepDate = format(new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000), 'yyyy-MM-dd');
          // +1 because "antall netter" = nights at destination (from arrival day, not departure day)
          // For long-haul flights the arrival is typically the next day after departure
          const searchRetDate = addDays(searchDepDate, tripNights + 1);

          // CRITICAL: Check that BOTH departure AND return dates are within the selected period
          // Compare as strings (YYYY-MM-DD) to avoid timezone-shifted Date comparisons
          if (searchRetDate > format(endDate, 'yyyy-MM-dd')) {
            console.log(`Skipping ${searchDepDate}: return date ${searchRetDate} is after ${format(endDate, 'yyyy-MM-dd')}`);
            continue; // Skip if return date is outside the period
          }

          // Skip if this is the original search date
          if (searchDepDate === departureDateStr) continue;

          try {
            const offers = await searchFlightsApi(departure, destination, returnFrom, returnTo, searchDepDate, searchRetDate, pax, currency);
            const processed = processFlightOffers(offers, { date: searchDepDate, nightsDiff: 0 }, pax, intNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);

            // Use exactly the same B&B logic as the main search
            const intervalCats = categorizeFlights(processed, t, departure, language, allowTwoStopBB, useCustomMaxBBHours ? customMaxBBHours : null);
            const bestForDate = intervalCats.bestAndCheapest;

            if (bestForDate) {
              const flightWithDate = { ...bestForDate, searchDate: searchDepDate };
              allIntervalFlights.push(flightWithDate);

              const airline = flightAirlines(bestForDate, language);
              allValidResults.push({
                departureDate: searchDepDate,
                returnDate: searchRetDate,
                price: bestForDate.price,
                currency: bestForDate.currency,
                airline,
                flight: flightWithDate
              });

              if (!bestInterval || isBetterBB(flightWithDate, bestInterval, language)) {
                bestInterval = flightWithDate;
              }
            }

            // BESTE (best quality) per date
            if (intervalIncludeBeste && intervalCats.bestQuality) {
              const bq = { ...intervalCats.bestQuality, searchDate: searchDepDate };
              const bqAirline = flightAirlines(bq, language);
              allBesteResults.push({ departureDate: searchDepDate, returnDate: searchRetDate, price: bq.price, currency: bq.currency, airline: bqAirline, flight: bq });
              if (!bestBesteInterval || bq.totalDurationMinutes < bestBesteInterval.totalDurationMinutes) {
                bestBesteInterval = bq;
              }
            }

            // BILLIGSTE (cheapest extended) per date
            if (intervalIncludeBilligste && intervalCats.cheapestExtended) {
              const ce = { ...intervalCats.cheapestExtended, searchDate: searchDepDate };
              const ceAirline = flightAirlines(ce, language);
              allBilligsteResults.push({ departureDate: searchDepDate, returnDate: searchRetDate, price: ce.price, currency: ce.currency, airline: ceAirline, flight: ce });
              if (!bestBilligsteInterval || ce.price < bestBilligsteInterval.price) {
                bestBilligsteInterval = ce;
              }
            }
          } catch (err) {
            console.log(`Interval search for ${searchDepDate} failed:`, err);
          }
          if (signal.aborted) break;

          // ADD NIGHTS per date (search extra return dates)
          if (intervalIncludeAddNights && intervalAddNightsCount > 0 && !signal.aborted) {
            for (let n = 1; n <= intervalAddNightsCount; n++) {
              const addRetDate = addDays(searchDepDate, tripNights + n + 1);
              try {
                const addOffers = await searchFlightsApi(departure, destination, returnFrom, returnTo, searchDepDate, addRetDate, pax, currency);
                const addProcessed = processFlightOffers(addOffers, { date: searchDepDate, nightsDiff: n }, pax, intNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);
                const addCats = categorizeFlights(addProcessed, t, departure, language, allowTwoStopBB, useCustomMaxBBHours ? customMaxBBHours : null);
                if (addCats.bestAndCheapest) {
                  const f = { ...addCats.bestAndCheapest, searchDate: searchDepDate, nightsDiff: n };
                  const fAirline = flightAirlines(f, language);
                  allAddNightsResults.push({ departureDate: searchDepDate, returnDate: addRetDate, price: f.price, currency: f.currency, airline: fAirline, flight: f });
                  if (!bestAddNightsInterval || isBetterBB(f, bestAddNightsInterval, language)) {
                    bestAddNightsInterval = f;
                  }
                }
              } catch (err) {
                console.log(`Interval add nights +${n} for ${searchDepDate} failed:`, err);
              }
              if (signal.aborted) break;
            }
          }

          // REMOVE NIGHTS per date (search shorter return dates)
          if (intervalIncludeRemoveNights && intervalRemoveNightsCount > 0 && !signal.aborted) {
            for (let n = 1; n <= intervalRemoveNightsCount; n++) {
              if (tripNights - n < 1) continue;
              const remRetDate = addDays(searchDepDate, tripNights - n + 1);
              try {
                const remOffers = await searchFlightsApi(departure, destination, returnFrom, returnTo, searchDepDate, remRetDate, pax, currency);
                const remProcessed = processFlightOffers(remOffers, { date: searchDepDate, nightsDiff: -n }, pax, intNightFlights, nightFlightStart, nightFlightEnd, excludedAirlines);
                const remCats = categorizeFlights(remProcessed, t, departure, language, allowTwoStopBB, useCustomMaxBBHours ? customMaxBBHours : null);
                if (remCats.bestAndCheapest) {
                  const f = { ...remCats.bestAndCheapest, searchDate: searchDepDate, nightsDiff: -n };
                  const fAirline = flightAirlines(f, language);
                  allRemoveNightsResults.push({ departureDate: searchDepDate, returnDate: remRetDate, price: f.price, currency: f.currency, airline: fAirline, flight: f });
                  if (!bestRemoveNightsInterval || isBetterBB(f, bestRemoveNightsInterval, language)) {
                    bestRemoveNightsInterval = f;
                  }
                }
              } catch (err) {
                console.log(`Interval remove nights -${n} for ${searchDepDate} failed:`, err);
              }
              if (signal.aborted) break;
            }
          }
        }

        // ALWAYS show the best interval option (by score) - even if more expensive!
        // User wants to see the result if the checkbox is enabled
        if (signal.aborted) return;
        if (bestInterval) {
          intervalFound = true;
          setDateIntervalResult({ ...bestInterval, recommendReason: t.bestAndCheapest });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
          
          // Vis ALLE datoer sjekket i perioden (deduplisert: billigste per dato-par)
          const seenDates = new Map<string, typeof allValidResults[number]>();
          for (const r of allValidResults) {
            const key = `${r.departureDate}_${r.returnDate}`;
            const existing = seenDates.get(key);
            if (!existing || r.price < existing.price) {
              seenDates.set(key, r);
            }
          }
          const alternatives = Array.from(seenDates.values())
            .sort((a, b) => new Date(a.departureDate).getTime() - new Date(b.departureDate).getTime());
          
          setIntervalAlternatives(alternatives);
          setShowIntervalAlternatives(true); // Auto-ekspander datoliste
        } else {
          setIntervalAlternatives([]);
        }

        // Set extended interval results
        const dedup = (arr: typeof allValidResults) => {
          const seen = new Map<string, typeof arr[number]>();
          for (const r of arr) {
            const key = `${r.departureDate}_${r.returnDate}`;
            const existing = seen.get(key);
            if (!existing || r.price < existing.price) seen.set(key, r);
          }
          return Array.from(seen.values()).sort((a, b) => new Date(a.departureDate).getTime() - new Date(b.departureDate).getTime());
        };

        if (intervalIncludeBeste && bestBesteInterval) {
          setIntervalBesteResult({ best: bestBesteInterval, alternatives: dedup(allBesteResults) });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        }
        if (intervalIncludeBilligste && bestBilligsteInterval) {
          setIntervalBilligsteResult({ best: bestBilligsteInterval, alternatives: dedup(allBilligsteResults) });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        }
        if (intervalIncludeAddNights && bestAddNightsInterval) {
          setIntervalAddNightsResult({ best: bestAddNightsInterval, alternatives: dedup(allAddNightsResults) });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        }
        if (intervalIncludeRemoveNights && bestRemoveNightsInterval) {
          setIntervalRemoveNightsResult({ best: bestRemoveNightsInterval, alternatives: dedup(allRemoveNightsResults) });
          setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
        }
        
        // Find best interval option for each selected airline
        if (usePreferredAirline && selectedAirlines.length > 0 && allIntervalFlights.length > 0) {
          for (const airlineCode of selectedAirlines) {
            const airlineName = airlineNames[airlineCode];
            const preferredIntervalFlights = allIntervalFlights.filter(f => hasPreferredAirline(f, airlineCode));
            
            if (preferredIntervalFlights.length > 0) {
              const preferredInterval = preferredIntervalFlights.reduce((best, current) => 
                current.price < best.price ? current : best
              );
              
              if (preferredInterval.price < basePrice) {
                setPreferredAirlineResults(prev => ({
                  ...prev,
                  dateInterval: preferredInterval.price < (prev.dateInterval?.price || Infinity)
                    ? { ...preferredInterval, recommendReason: `${airlineName} - ${t.bestAndCheapest}` }
                    : prev.dateInterval
                }));
                setHasPreferredAirlineResults(true);
                addFlight(toFlightInfo(preferredInterval, `${airlineName} - ${t.bestAndCheapest}`));
                setSearchProgress(prev => ({ ...prev, current: prev.current + 1 }));
              }
            }
          }
        }
      }

      // Toast notification
      if (categories?.bestAndCheapest || categories?.bestQuality || categories?.cheapestExtended || intervalFound) {
        toast.success(language === "no" ? "Flyreiser funnet!" : "Flyrejser fundet!");
      } else {
        toast.info(t.noResults);
      }

    } catch (err) {
      // Don't show error if search was manually aborted
      if (err instanceof Error && err.name === 'AbortError') {
        console.log('Search was aborted by user');
        return;
      }
      
      console.error("Flight search error:", err);
      setError(err instanceof Error ? err.message : t.error);
      toast.error(t.error);
    } finally {
      setIsSearching(false);
      setAbortController(null);
    }
  }

  return (
    <TooltipProvider>
      <div className="space-y-2">
      <Dialog open={passwordDialogOpen} onOpenChange={(open) => {
        if (!passwordSaving) {
          setPasswordDialogOpen(open);
          if (!open) setFarewisePassword("");
        }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Farewise NO-passord</DialogTitle>
            <DialogDescription>
              Skriv inn passordet. Det lagres kryptert for Windows-brukeren på denne maskinen og brukes ved senere søk.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={async (event) => {
            event.preventDefault();
            if (!farewisePassword.trim()) {
              toast.error("Skriv inn Farewise-passordet.");
              return;
            }
            setPasswordSaving(true);
            try {
              await window.electron.invoke("farewise:setNoPassword", farewisePassword);
              setFarewisePassword("");
              setPasswordDialogOpen(false);
              setError(null);
              toast.success("Passordet er lagret. Start flysøket på nytt.");
            } catch (err) {
              toast.error(err instanceof Error ? err.message : String(err));
            } finally {
              setPasswordSaving(false);
            }
          }} className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="farewise-no-password">Passord</Label>
              <Input id="farewise-no-password" type="password" autoComplete="current-password"
                value={farewisePassword} onChange={(event) => setFarewisePassword(event.target.value)} />
            </div>
            <DialogFooter>
              <Button type="submit" disabled={passwordSaving}>
                {passwordSaving ? "Lagrer..." : "Lagre passord"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {/* Search Form */}
      <Card className="border-border/50">
        <CardContent className="pt-2">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">

            {/* FRA (AVREISE) */}
            <div className="space-y-1">
              <Label>{t.from}</Label>
              <Input
                value={departure}
                onChange={(e) =>
                  setDeparture(e.target.value.toUpperCase().slice(0, 3))
                }
                placeholder={t.iataPlaceholder}
                className="uppercase bg-muted/30"
                maxLength={3}
              />
            </div>

            {/* TIL (DESTINASJON) */}
            <div className="space-y-1">
              <Label>{t.to}</Label>
              <Input
                value={destination}
                onChange={(e) =>
                  setDestination(e.target.value.toUpperCase().slice(0, 3))
                }
                placeholder={t.iataPlaceholder}
                className="uppercase bg-muted/30"
                maxLength={3}
              />
            </div>

            {/* Adults */}
            <div className="space-y-1">
              <Label>{t.passengers}</Label>
              <Select value={passengers} onValueChange={setPassengers}>
                <SelectTrigger className="bg-muted/30">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="bg-background z-50 max-h-[300px] overflow-y-auto">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                    <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 mt-2">

            {/* RETUR FRA */}
            <div className="space-y-1">
              <Label>{t.returnFrom}</Label>
              <Input
                value={returnFrom}
                onChange={(e) =>
                  setReturnFrom(e.target.value.toUpperCase().slice(0, 3))
                }
                placeholder={t.iataPlaceholder}
                className="uppercase bg-muted/30"
                maxLength={3}
              />
            </div>

            {/* Return To - Free IATA input */}
            <div className="space-y-1">
              <Label>{t.returnTo}</Label>
              <Input
                value={returnTo}
                onChange={(e) => setReturnTo(e.target.value.toUpperCase().slice(0, 3))}
                placeholder={t.iataPlaceholder}
                className="uppercase bg-muted/30"
                maxLength={3}
              />
            </div>
            
            {/* Children */}
            <div className="space-y-1">
              <Label>{t.children}</Label>
              <Select value={children} onValueChange={setChildren}>
                <SelectTrigger className="bg-muted/30">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="bg-background z-50 max-h-[300px] overflow-y-auto">
                  {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                    <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 mt-2">

            {/* Departure Date */}
            <div className="space-y-1">
              <Label htmlFor="departure-date">{t.departDate}</Label>
              <div className="flex gap-2">
                <Input
                  id="departure-date"
                  placeholder="DDMM (f.eks. 0510)"
                  value={departureDateInput}
                  onChange={(e) => setDepartureDateInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const parsed = parseDDMM(departureDateInput);
                      if (parsed) {
                        setDepartureDate(parsed);
                        setDepartureDateInput(format(parsed, 'dd.MM.yyyy'));
                      }
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseDDMM(departureDateInput);
                    if (parsed) {
                      setDepartureDate(parsed);
                      setDepartureDateInput(format(parsed, 'dd.MM.yyyy'));
                    } else if (departureDate) {
                      setDepartureDateInput(format(departureDate, 'dd.MM.yyyy'));
                    }
                  }}
                  className="bg-muted/30 flex-1"
                />
                <Popover open={departureDateOpen} onOpenChange={setDepartureDateOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="icon" className="bg-muted/30">
                      <CalendarIcon className="h-4 w-4" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" side="bottom" align="start" avoidCollisions={false}>
                    <Calendar
                      mode="single"
                      selected={departureDate}
                      onSelect={(date) => {
                        setDepartureDate(date);
                        setDepartureDateInput(date ? format(date, 'dd.MM.yyyy') : '');
                        setDepartureDateOpen(false);
                      }}
                      disabled={(date) => date < today || date > maxDate}
                      initialFocus
                      locale={dayPickerLocale}
                    />
                  </PopoverContent>
                </Popover>
              </div>
            </div>

            {/* Return Date */}
            <div className="space-y-1">
              <Label htmlFor="return-date">{t.returnDate}</Label>
              <div className="flex gap-2">
                <Input
                  id="return-date"
                  placeholder="DDMM (f.eks. 1510)"
                  value={returnDateInput}
                  onChange={(e) => setReturnDateInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const parsed = parseDDMM(returnDateInput);
                      if (parsed) {
                        setReturnDate(parsed);
                        setReturnDateInput(format(parsed, 'dd.MM.yyyy'));
                      }
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseDDMM(returnDateInput);
                    if (parsed) {
                      setReturnDate(parsed);
                      setReturnDateInput(format(parsed, 'dd.MM.yyyy'));
                    } else if (returnDate) {
                      setReturnDateInput(format(returnDate, 'dd.MM.yyyy'));
                    }
                  }}
                  className="bg-muted/30 flex-1"
                />
                <Popover open={returnDateOpen} onOpenChange={setReturnDateOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="icon" className="bg-muted/30">
                      <CalendarIcon className="h-4 w-4" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" side="bottom" align="start" avoidCollisions={false}>
                    <Calendar
                      mode="single"
                      selected={returnDate}
                      defaultMonth={departureDate || returnDate || today}
                      onSelect={(date) => {
                        setReturnDate(date);
                        setReturnDateInput(date ? format(date, 'dd.MM.yyyy') : '');
                        setReturnDateOpen(false);
                      }}
                      disabled={(date) => {
                        const minDate = departureDate || today;
                        return date < minDate || date > maxDate;
                      }}
                      initialFocus
                      locale={dayPickerLocale}
                    />
                  </PopoverContent>
                </Popover>
              </div>
            </div>
          </div>

          {/* Flexible Options */}
          <div className="mt-2 pt-2 border-t border-border/50 space-y-3">

            {/* 2 rader × 3 kolonner */}
            <div className="grid grid-cols-3 gap-x-6 gap-y-3">

              {/* Rad 1 – Kol 1: Fleksible datoer */}
              <div className="flex items-center gap-2">
                <Checkbox
                  id="flexibleDates"
                  checked={flexibleDates}
                  onCheckedChange={(checked) => setFlexibleDates(checked === true)}
                />
                <div className="flex items-center gap-2">
                  <Label htmlFor="flexibleDates" className="flex items-center gap-2 cursor-pointer">
                    {t.flexibleDates}
                    <Select
                      value={String(flexibleNights)}
                      onValueChange={(v) => setFlexibleNights(parseInt(v))}
                      disabled={!flexibleDates}
                    >
                      <SelectTrigger className="w-16 h-8 bg-muted/30">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" className="bg-background z-50 max-h-[200px] overflow-y-auto">
                        {[1, 2, 3, 4, 5, 7].map((n) => (
                          <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {t.nights}
                  </Label>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <Info className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="w-80">
                      <div className="flex gap-2">
                        <Info className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" />
                        <p className="text-sm text-muted-foreground">{t.flexibleDatesInfo}</p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>

              {/* Rad 1 – Kol 2: Fjern netter */}
              <div className="flex items-center gap-2">
                <Checkbox
                  id="removeNights"
                  checked={removeNights}
                  onCheckedChange={(checked) => setRemoveNights(checked === true)}
                />
                <div className="flex items-center gap-2">
                  <Label htmlFor="removeNights" className="flex items-center gap-2 cursor-pointer">
                    {t.removeNights}
                    <Select
                      value={String(removeNightsCount)}
                      onValueChange={(v) => setRemoveNightsCount(parseInt(v))}
                      disabled={!removeNights}
                    >
                      <SelectTrigger className="w-16 h-8 bg-muted/30">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" className="bg-background z-50 max-h-[200px] overflow-y-auto">
                        {[1, 2, 3, 4, 5, 7].map((n) => (
                          <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {t.nightsLess}
                  </Label>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <Info className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="w-80">
                      <div className="flex gap-2">
                        <Info className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" />
                        <p className="text-sm text-muted-foreground">{t.removeNightsInfo}</p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>

              {/* Rad 1 – Kol 3: Legg til netter */}
              <div className="flex items-center gap-2">
                <Checkbox
                  id="addNights"
                  checked={addNights}
                  onCheckedChange={(checked) => setAddNights(checked === true)}
                />
                <div className="flex items-center gap-2">
                  <Label htmlFor="addNights" className="flex items-center gap-2 cursor-pointer">
                    {t.addNights}
                    <Select
                      value={String(addNightsCount)}
                      onValueChange={(v) => setAddNightsCount(parseInt(v))}
                      disabled={!addNights}
                    >
                      <SelectTrigger className="w-16 h-8 bg-muted/30">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" className="bg-background z-50 max-h-[200px] overflow-y-auto">
                        {[1, 2, 3, 4, 5, 7].map((n) => (
                          <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {t.nightsExtra}
                  </Label>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <Info className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="w-80">
                      <div className="flex gap-2">
                        <Info className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" />
                        <p className="text-sm text-muted-foreground">{t.addNightsInfo}</p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>

              {/* Rad 2 – Kol 1: Velg flyselskap */}
              <div className="flex items-center gap-2">
                <Checkbox
                  id="preferredAirline"
                  checked={usePreferredAirline}
                  onCheckedChange={(checked) => setUsePreferredAirline(checked === true)}
                />
                <div className="flex items-center gap-2">
                  <Label htmlFor="preferredAirline" className="cursor-pointer font-semibold">
                    {t.preferredAirline}
                  </Label>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <Info className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="w-80">
                      <div className="flex gap-2">
                        <Info className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" />
                        <p className="text-sm text-muted-foreground">{t.preferredAirlineInfo}</p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>

              {/* Rad 2 – Kol 2: Tillat nattfly i tidsrom */}
              <div className="flex items-center gap-2">
                <Checkbox
                  id="allowNightFlights"
                  checked={allowNightFlights}
                  onCheckedChange={(checked) => setAllowNightFlights(checked === true)}
                />
                <Label htmlFor="allowNightFlights" className="cursor-pointer">
                  {language === 'da' ? 'Tillad natfly i tidsrum' : 'Tillat nattfly i tidsrom'}
                </Label>
              </div>

              {/* Rad 2 – Kol 4: Kun Business class */}
              <div className="flex items-center gap-2">
                <Checkbox
                  id="onlyBusinessClass"
                  checked={onlyBusinessClass}
                  onCheckedChange={(checked) => setOnlyBusinessClass(checked === true)}
                />
                <Label htmlFor="onlyBusinessClass" className="cursor-pointer">
                  {language === 'da' ? 'Kun Business class' : 'Kun Business class'}
                </Label>
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  id="allowTwoStopBB"
                  checked={allowTwoStopBB}
                  onCheckedChange={(checked) => setAllowTwoStopBB(checked === true)}
                />
                <div className="flex items-center gap-2">
                  <Label htmlFor="allowTwoStopBB" className="cursor-pointer text-sm">
                    {t.allowTwoStopBB}
                  </Label>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <Info className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="w-80">
                      <div className="flex gap-2">
                        <Info className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" />
                        <p className="text-sm text-muted-foreground">{t.allowTwoStopBBInfo}</p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>

            </div>

            {/* Maks reisetid B&B – full bredde under gridet */}
            <div className="flex items-center gap-3 pt-1">
              <Checkbox
                id="useCustomMaxBBHours"
                checked={useCustomMaxBBHours}
                onCheckedChange={(checked) => {
                  setUseCustomMaxBBHours(checked === true);
                  if (!checked) setCustomMaxBBHours(getMaxBestAndCheapestDurationHours(departure || 'OSL'));
                }}
              />
              <div className="flex items-center gap-1.5">
                <Label htmlFor="useCustomMaxBBHours" className="cursor-pointer text-sm whitespace-nowrap">
                  {language === 'da' ? 'Maks reisetid B&B:' : 'Maks reisetid B&B:'}
                </Label>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button className="text-muted-foreground hover:text-foreground transition-colors">
                      <Info className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="w-80">
                    <div className="flex gap-2">
                      <Info className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" />
                      <p className="text-sm text-muted-foreground">
                        {language === 'da'
                          ? `Som standard bruges maks ${getMaxBestAndCheapestDurationHours(departure || 'OSL')}t samlet reisetid for 'Bedste og billigste'. Sæt kryds for at justere med ±5t (${getMaxBestAndCheapestDurationHours(departure || 'OSL') - 5}–${getMaxBestAndCheapestDurationHours(departure || 'OSL') + 5}t). Gælder også datointervall-søgning.`
                          : `Standard maks reisetid for 'Beste og billigste' er ${getMaxBestAndCheapestDurationHours(departure || 'OSL')}t (20t fra OSL/HAM/CPH, 22t fra andre flyplasser). Kryss av for å justere med ±5t (${getMaxBestAndCheapestDurationHours(departure || 'OSL') - 5}–${getMaxBestAndCheapestDurationHours(departure || 'OSL') + 5}t). Gjelder også datointervall-søk.`}
                      </p>
                    </div>
                  </TooltipContent>
                </Tooltip>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setCustomMaxBBHours(h => Math.max(getMaxBestAndCheapestDurationHours(departure || 'OSL') - 5, h - 1))}
                  disabled={!useCustomMaxBBHours}
                  className="w-7 h-7 rounded border border-border bg-muted/30 flex items-center justify-center text-base font-bold hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed select-none"
                >−</button>
                <span className={`w-14 text-center text-sm font-semibold ${!useCustomMaxBBHours ? 'text-muted-foreground' : 'text-foreground'}`}>
                  {useCustomMaxBBHours ? customMaxBBHours : getMaxBestAndCheapestDurationHours(departure || 'OSL')}t
                </span>
                <button
                  onClick={() => setCustomMaxBBHours(h => Math.min(getMaxBestAndCheapestDurationHours(departure || 'OSL') + 5, h + 1))}
                  disabled={!useCustomMaxBBHours}
                  className="w-7 h-7 rounded border border-border bg-muted/30 flex items-center justify-center text-base font-bold hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed select-none"
                >+</button>
              </div>
              {useCustomMaxBBHours && (
                <span className="text-xs text-muted-foreground">
                  ({language === 'da' ? `standard: ${getMaxBestAndCheapestDurationHours(departure || 'OSL')}t` : `standard: ${getMaxBestAndCheapestDurationHours(departure || 'OSL')}t`})
                </span>
              )}
            </div>

            {/* Nattfly tidsrom – vises under gridet når aktivert */}
            {allowNightFlights && (
              <div className="flex flex-wrap items-center gap-2 pl-1">
                <Label className="text-sm text-muted-foreground whitespace-nowrap">
                  {language === 'da' ? 'Tilladt tidsrum:' : 'Tillatt tidsrom:'}
                </Label>
                <Input
                  type="time"
                  value={nightFlightStart}
                  onChange={(e) => setNightFlightStart(e.target.value)}
                  className="w-24 h-8 bg-muted/30 text-sm"
                />
                <span className="text-muted-foreground">–</span>
                <Input
                  type="time"
                  value={nightFlightEnd}
                  onChange={(e) => setNightFlightEnd(e.target.value)}
                  className="w-24 h-8 bg-muted/30 text-sm"
                />
              </div>
            )}

            {/* Flyselskap sub-panel – vises under gridet når aktivert */}
            {usePreferredAirline && (
              <div className="border border-border/30 rounded-md p-3 bg-muted/10 space-y-3">
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-2">
                    {language === 'da' ? 'Vis kun flyselskab:' : 'Vis kun flyselskap:'}
                  </p>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                    {Object.entries(airlineNames).map(([code, name]) => (
                      <div key={code} className="flex items-center gap-2">
                        <Checkbox
                          id={`airline-include-${code}`}
                          checked={selectedAirlines.includes(code)}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              setSelectedAirlines(prev => [...prev, code]);
                              setExcludedAirlines(prev => prev.filter(c => c !== code));
                            } else {
                              setSelectedAirlines(prev => prev.filter(c => c !== code));
                            }
                          }}
                        />
                        <Label htmlFor={`airline-include-${code}`} className="cursor-pointer text-sm">
                          {name} ({code})
                        </Label>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="border-t border-border/30 pt-3">
                  <p className="text-xs font-semibold text-muted-foreground mb-2">
                    {language === 'da' ? 'Udeluk flyselskab:' : 'Utelukk flyselskap:'}
                  </p>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                    {Object.entries(airlineNames).map(([code, name]) => (
                      <div key={code} className="flex items-center gap-2">
                        <Checkbox
                          id={`airline-exclude-${code}`}
                          checked={excludedAirlines.includes(code)}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              setExcludedAirlines(prev => [...prev, code]);
                              setSelectedAirlines(prev => prev.filter(c => c !== code));
                            } else {
                              setExcludedAirlines(prev => prev.filter(c => c !== code));
                            }
                          }}
                        />
                        <Label htmlFor={`airline-exclude-${code}`} className="cursor-pointer text-sm">
                          {name} ({code})
                        </Label>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Date Interval Option */}
            <div className="pt-2 border-t border-border/30">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="dateInterval"
                    checked={useDateInterval}
                    onCheckedChange={(checked) => setUseDateInterval(checked === true)}
                  />
                  <Label htmlFor="dateInterval" className="cursor-pointer whitespace-nowrap">
                    {t.dateInterval}:
                  </Label>
                  <TooltipProvider delayDuration={0}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button className="text-amber-500 hover:text-amber-600 transition-colors">
                          <AlertTriangle className="h-4 w-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="w-80 p-3">
                        <div className="flex gap-2">
                          <AlertTriangle className="h-5 w-5 text-amber-500 flex-shrink-0 mt-0.5" />
                          <div className="text-sm space-y-1">
                            <p className="font-semibold text-amber-500">
                              {language === 'da' ? 'OBS: Kan tage lang tid!' : 'OBS: Kan ta lang tid!'}
                            </p>
                            <p className="text-muted-foreground">
                              {language === 'da'
                                ? <span>Søger på <strong className="text-foreground">ALLE</strong> datoer i perioden med valgt antal nætter. Bruger samme kriterier som &apos;Bedste og billigste&apos;. Viser det bedste og billigste alternativ og andre datoer med lignende pris (±600 kr).</span>
                                : <span>Søker på <strong className="text-foreground">ALLE</strong> datoer i perioden med valgt antall netter. Bruker samme kriterier som &apos;Beste og billigste&apos;. Viser det beste og billigste alternativet og andre datoer med lignende pris (±600 kr).</span>
                              }
                            </p>
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
                
                {/* Airport route reminder when interval is enabled */}
                {useDateInterval && (
                  <div className="text-xs text-muted-foreground bg-muted/40 rounded px-2 py-1">
                    {departure} → {destination} / {returnFrom} → {returnTo}
                  </div>
                )}
                
                {/* Earliest departure */}
                <div className="space-y-1 flex-1 min-w-[180px]">
                  <Label>{t.earliestDeparture}</Label>
                  <div className="flex gap-2">
                    <Input
                      placeholder="DDMM (f.eks. 0510)"
                      value={earliestDateInput}
                      onChange={(e) => setEarliestDateInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const parsed = parseDDMM(earliestDateInput);
                          if (parsed) {
                            setEarliestDeparture(parsed);
                            setEarliestDateInput(format(parsed, 'dd.MM.yyyy'));
                          }
                        }
                      }}
                      onBlur={() => {
                        const parsed = parseDDMM(earliestDateInput);
                        if (parsed) {
                          setEarliestDeparture(parsed);
                          setEarliestDateInput(format(parsed, 'dd.MM.yyyy'));
                        } else if (earliestDeparture) {
                          setEarliestDateInput(format(earliestDeparture, 'dd.MM.yyyy'));
                        }
                      }}
                      className="w-[120px] bg-muted/30 flex-1"
                      disabled={!useDateInterval}
                    />
                    <Popover open={earliestDateOpen} onOpenChange={setEarliestDateOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          size="icon"
                          className="bg-muted/30"
                          disabled={!useDateInterval}
                        >
                          <CalendarIcon className="h-4 w-4" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" side="bottom" align="start" avoidCollisions={false}>
                        <Calendar
                          mode="single"
                          selected={earliestDeparture}
                          defaultMonth={earliestDeparture || today}
                          onSelect={(date) => {
                            setEarliestDeparture(date);
                            setEarliestDateInput(date ? format(date, 'dd.MM.yyyy') : '');
                            setEarliestDateOpen(false);
                          }}
                          disabled={(date) => date < today || date > maxDate}
                          initialFocus
                          locale={dayPickerLocale}
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
                
                {/* Arrow between dates */}
                <div className="flex items-center justify-center px-2">
                  <span className="text-muted-foreground text-lg">→</span>
                </div>
                
                {/* Latest departure */}
                <div className="space-y-1 flex-1 min-w-[180px]">
                  <Label>{t.latestDeparture}</Label>
                  <div className="flex gap-2">
                    <Input
                      placeholder="DDMM (f.eks. 1510)"
                      value={latestDateInput}
                      onChange={(e) => setLatestDateInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const parsed = parseDDMM(latestDateInput);
                          if (parsed) {
                            setLatestDeparture(parsed);
                            setLatestDateInput(format(parsed, 'dd.MM.yyyy'));
                          }
                        }
                      }}
                      onBlur={() => {
                        const parsed = parseDDMM(latestDateInput);
                        if (parsed) {
                          setLatestDeparture(parsed);
                          setLatestDateInput(format(parsed, 'dd.MM.yyyy'));
                        } else if (latestDeparture) {
                          setLatestDateInput(format(latestDeparture, 'dd.MM.yyyy'));
                        }
                      }}
                      className="w-[120px] bg-muted/30 flex-1"
                      disabled={!useDateInterval}
                    />
                    <Popover open={latestDateOpen} onOpenChange={setLatestDateOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          size="icon"
                          className="bg-muted/30"
                          disabled={!useDateInterval}
                        >
                          <CalendarIcon className="h-4 w-4" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" side="bottom" align="end">
                        <Calendar
                          mode="single"
                          selected={latestDeparture}
                          defaultMonth={earliestDeparture || latestDeparture || today}
                          onSelect={(date) => {
                            setLatestDeparture(date);
                            setLatestDateInput(date ? format(date, 'dd.MM.yyyy') : '');
                            setLatestDateOpen(false);
                          }}
                          disabled={(date) => {
                            const minDate = earliestDeparture || today;
                            return date < minDate || date > maxDate;
                          }}
                          initialFocus
                          locale={dayPickerLocale}
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
                
                {/* Number of nights for interval search */}
                <div className="space-y-1 min-w-[140px]">
                  <Label htmlFor="intervalNights">
                    {language === 'da' ? 'Antal nætter' : 'Antall netter'}
                  </Label>
                  <Select 
                    value={String(intervalNights)} 
                    onValueChange={(v) => setIntervalNights(parseInt(v))}
                    disabled={!useDateInterval}
                  >
                    <SelectTrigger className="w-full h-10 bg-muted/30">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" className="bg-background z-50 max-h-[200px] overflow-y-auto">
                      {[...Array(30)].map((_, i) => (
                        <SelectItem key={i + 1} value={String(i + 1)}>{i + 1}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Extended interval categories */}
              {useDateInterval && (
                <div className="mt-3 pl-6 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    {language === 'da' ? 'Ekstra kategorier i intervallsøgning:' : 'Ekstra kategorier i intervallsøk:'}
                  </p>
                  <div className="flex flex-wrap gap-x-6 gap-y-2">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="intervalBeste"
                        checked={intervalIncludeBeste}
                        onCheckedChange={(c) => setIntervalIncludeBeste(c === true)}
                      />
                      <Label htmlFor="intervalBeste" className="cursor-pointer text-sm">{t.beste}</Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="intervalBilligste"
                        checked={intervalIncludeBilligste}
                        onCheckedChange={(c) => setIntervalIncludeBilligste(c === true)}
                      />
                      <Label htmlFor="intervalBilligste" className="cursor-pointer text-sm">{t.cheapest}</Label>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="intervalAddNights"
                          checked={intervalIncludeAddNights}
                          onCheckedChange={(c) => setIntervalIncludeAddNights(c === true)}
                        />
                        <Label htmlFor="intervalAddNights" className="cursor-pointer text-sm">
                          {language === 'da' ? 'Tilføj nætter +' : 'Legg til netter +'}
                        </Label>
                      </div>
                      {intervalIncludeAddNights && (
                        <Select value={String(intervalAddNightsCount)} onValueChange={(v) => setIntervalAddNightsCount(parseInt(v))}>
                          <SelectTrigger className="w-[60px] h-7 text-xs bg-muted/30"><SelectValue /></SelectTrigger>
                          <SelectContent position="popper" className="bg-background z-50">
                            {[1,2,3].map(n => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="intervalRemoveNights"
                          checked={intervalIncludeRemoveNights}
                          onCheckedChange={(c) => setIntervalIncludeRemoveNights(c === true)}
                        />
                        <Label htmlFor="intervalRemoveNights" className="cursor-pointer text-sm">
                          {language === 'da' ? 'Fjern nætter -' : 'Fjern netter -'}
                        </Label>
                      </div>
                      {intervalIncludeRemoveNights && (
                        <Select value={String(intervalRemoveNightsCount)} onValueChange={(v) => setIntervalRemoveNightsCount(parseInt(v))}>
                          <SelectTrigger className="w-[60px] h-7 text-xs bg-muted/30"><SelectValue /></SelectTrigger>
                          <SelectContent position="popper" className="bg-background z-50">
                            {[1,2,3].map(n => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 border-t border-border/30 pt-2">
                    <p className="text-xs font-medium text-muted-foreground mb-1">
                      {language === 'da' ? 'Intervall-overstyr:' : 'Intervall-overstyring:'}
                    </p>
                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="intervalAllowNightFlights"
                          checked={intervalAllowNightFlights}
                          onCheckedChange={(c) => setIntervalAllowNightFlights(c === true)}
                        />
                        <Label htmlFor="intervalAllowNightFlights" className="cursor-pointer text-sm">
                          {language === 'da' ? 'Tillad natfly i tidsrum' : 'Tillat nattfly i tidsrom'}
                        </Label>
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] text-amber-500/80">
                    {language === 'da'
                      ? '⚠ Ekstra kategorier øger søgetiden markant'
                      : '⚠ Ekstra kategorier øker søketiden markant'}
                  </p>
                </div>
              )}
            </div>

            {/* Search and Cancel Buttons */}
            <div className="mt-4 flex gap-3 justify-center">
              <Button
                onClick={handleSearch}
                disabled={isSearching}
                variant="outline"
                className="gap-2 border-2 border-primary min-w-[220px]"
                size="lg"
              >
                {isSearching ? (
                  <>
                    <Search className="h-4 w-4 animate-spin" />
                    {t.searching} ({searchProgress.current}/{searchProgress.max})
                  </>
                ) : (
                  <>
                    <Plane className="h-4 w-4" />
                    {t.search}
                  </>
                )}
              </Button>

              {/* Avslutt søk-knapp - vises mens søket pågår */}
              {isSearching && (
                <Button
                  onClick={handleCancelSearch}
                  variant="outline"
                  className="gap-2 border-2 border-destructive text-destructive hover:bg-destructive hover:text-destructive-foreground min-w-[180px]"
                  size="lg"
                >
                  <AlertCircle className="h-4 w-4" />
                  {language === "no" ? "Avslutt søk" : "Afbryd søgning"}
                </Button>
              )}

              {/* Nullstill flysøk - vises når søk er ferdig */}
              {hasSearched && !isSearching && (
                <Button
                  onClick={handleReset}
                  variant="outline"
                  className="gap-2 border-2 border-muted-foreground text-muted-foreground hover:bg-muted min-w-[180px]"
                  size="lg"
                >
                  <RotateCcw className="h-4 w-4" />
                  {language === "no" ? "Nullstill flysøk" : "Nulstil flysøgning"}
                </Button>
              )}
            </div>
            {language === "no" && (
              <div className="mt-2 text-center">
                <Button type="button" variant="link" disabled={isSearching} onClick={() => setPasswordDialogOpen(true)}>
                  Endre Farewise NO-passord
                </Button>
              </div>
            )}
          </div> {/* slutten på Flexible Options */}
        </CardContent>
      </Card>

      {/* Error State */}
      {error && (
        <Card className="border-destructive/50 bg-destructive/5">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-destructive">
              <AlertCircle className="h-5 w-5" />
              <span>{error}</span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* MAIN RESULTS - ALWAYS SHOW ALL 3 CATEGORIES (≤20-22h/≤23h, NO night flights) */}
      {hasSearched && (!useDateInterval || (departureDate && returnDate)) && (
        <div className="space-y-6">
          {/* CATEGORY 1: Best and Cheapest (≤21h, no night) */}
          {mainResults.bestAndCheapest && (!onlyBusinessClass || mainResults.bestAndCheapest.travelClass === 'BUSINESS') && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Star className="h-5 w-5 text-primary fill-primary" />
                <div>
                  <h3 className="font-semibold text-foreground">{t.bestAndCheapest}</h3>
                  <p className="text-xs text-muted-foreground">{bestAndCheapestDesc}</p>
                  {bestAndCheapestUsesFallback && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                      {language === 'da'
                        ? '⚠ Ingen rejser opfylder alle betingelserne. Det bedste tilgængelige alternativ vises nedenfor.'
                        : '⚠ Ingen reiser oppfyller alle betingelsene. Det beste tilgjengelige alternativet vises nedenfor.'}
                    </p>
                  )}
                </div>
              </div>
              <div className="relative">
                <FlightResultCard
                  flight={mainResults.bestAndCheapest}
                  language={language}
                  translations={t}
                  formatTime={formatTime}
                  formatDate={formatDate}
                  formatDuration={formatDuration}
                  onSave={saveToPowerPointSingle}
                  title={t.bestAndCheapest}
                  childrenCount={parseInt(children)}
                  hasNightFlight={mainResults.bestAndCheapest.hasNightFlight}
                  onBookFarewise={handleFarewiseBooking}
                />
              </div>
            </div>
          )}
          {!isSearching && (!mainResults.bestAndCheapest || (onlyBusinessClass && mainResults.bestAndCheapest.travelClass !== 'BUSINESS')) && (
            <Card><CardContent className="pt-4 text-sm text-muted-foreground">
              <strong>{t.bestAndCheapest}:</strong> {language === 'da'
                ? 'Ingen rejser fundet inden for betingelserne. Prøv at udvide søgekriterierne for at finde det bedste tilgængelige alternativ.'
                : 'Ingen reiser funnet innenfor betingelsene. Prøv å utvide søkekriteriene for å finne det beste tilgjengelige alternativet.'}
            </CardContent></Card>
          )}

          {/* Kortere Oslo-mellomlanding: fant en billigere/bedre B&B-rute, men avvist pga. for kort Oslo-mellomlanding */}
          {shortOsloLayoverBestAndCheapest && (
            <div className="rounded-md border border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20 p-3 space-y-3">
              <button
                onClick={() => setShowShortOsloBestAndCheapest(v => !v)}
                className="flex items-center gap-2 w-full text-left text-sm text-amber-800 dark:text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="flex-1">
                  {language === 'da'
                    ? `${t.bestAndCheapest}: Der findes en rute med ${flightAirlines(shortOsloLayoverBestAndCheapest, language)}, men mellemlandingen i Oslo er for kort. Vil du se den?`
                    : `${t.bestAndCheapest}: Det finnes en rute med ${flightAirlines(shortOsloLayoverBestAndCheapest, language)}, men mellomlandingen i Oslo er for kort. Vil du se den?`}
                </span>
                <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${showShortOsloBestAndCheapest ? 'rotate-180' : ''}`} />
              </button>
              {showShortOsloBestAndCheapest && (
                <FlightResultCard
                  flight={shortOsloLayoverBestAndCheapest}
                  language={language}
                  translations={t}
                  formatTime={formatTime}
                  formatDate={formatDate}
                  formatDuration={formatDuration}
                  onSave={saveToPowerPointSingle}
                  title={t.bestAndCheapest}
                  childrenCount={parseInt(children)}
                  hasNightFlight={shortOsloLayoverBestAndCheapest.hasNightFlight}
                  onBookFarewise={handleFarewiseBooking}
                />
              )}
            </div>
          )}

          {/* PREFERRED AIRLINE: Best and Cheapest */}
          {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.bestAndCheapest && (!onlyBusinessClass || preferredAirlineResults.bestAndCheapest.travelClass === 'BUSINESS') && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Star className="h-5 w-5 text-blue-500 fill-blue-500" />
                <div>
                  <h3 className="font-semibold text-foreground">{preferredAirlineResults.bestAndCheapest.recommendReason}</h3>
                  <p className="text-xs text-muted-foreground">{bestAndCheapestDesc}</p>
                </div>
              </div>
              <div className="relative">
                <FlightResultCard
                  flight={preferredAirlineResults.bestAndCheapest}
                  language={language}
                  translations={t}
                  formatTime={formatTime}
                  formatDate={formatDate}
                  formatDuration={formatDuration}
                  onSave={saveToPowerPointSingle}
                  title={preferredAirlineResults.bestAndCheapest.recommendReason || t.bestAndCheapest}
                  childrenCount={parseInt(children)}
                  hasNightFlight={preferredAirlineResults.bestAndCheapest.hasNightFlight}
                  onBookFarewise={handleFarewiseBooking}
                />
              </div>
            </div>
          )}

          {/* NO PREFERRED AIRLINE RESULTS for this category */}
          {usePreferredAirline && selectedAirlines.length > 0 && hasSearched && !preferredAirlineResults.bestAndCheapest && (
            <Card className="border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                  <p className="text-sm text-amber-800 dark:text-amber-200">
                    {language === "no" 
                      ? `Ingen ruter funnet for ${t.bestAndCheapest} med ${selectedAirlines.map(c => airlineNames[c]).join(', ')}`
                      : `Ingen ruter fundet for ${t.bestAndCheapest} med ${selectedAirlines.map(c => airlineNames[c]).join(', ')}`
                    }
                  </p>
                </div>
              </CardContent>
            </Card>
          )}
          {/* CATEGORY 2: Best-quality itinerary, always distinct from Best and Cheapest */}
          {bestQualityResult && (!onlyBusinessClass || bestQualityResult.travelClass === 'BUSINESS') && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Trophy className="h-5 w-5 text-amber-500" />
                <div>
                  <h3 className="font-semibold text-foreground">{t.beste}</h3>
                  <p className="text-xs text-muted-foreground">{bestQualityDesc}</p>
                  {bestQualityUsesFallback && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                      {language === 'da'
                        ? '⚠ Ingen separat rejseplan opfyldte Bedste-kriterierne – viser næste bedste unikke rejse uden natfly.'
                        : '⚠ Ingen separat reiseplan oppfylte Beste-kriteriene – viser nest beste unike reise uten nattfly.'}
                    </p>
                  )}
                  {bestAndCheapestIsBest && (
                    <p className="text-xs text-muted-foreground italic">
                      {language === 'da'
                        ? `Bedste og billigste er også bedst efter kriterierne – viser næstbedste unikke rejseplan (≤${maxBestQualityHours}t).`
                        : `Beste og billigste er også best etter kriteriene – viser nest beste unike reiseplan (≤${maxBestQualityHours}t).`}
                    </p>
                  )}
                </div>
              </div>
              <FlightResultCard
                flight={bestQualityResult}
                language={language}
                translations={t}
                formatTime={formatTime}
                formatDate={formatDate}
                formatDuration={formatDuration}
                onSave={saveToPowerPointSingle}
                title={t.beste}
                childrenCount={parseInt(children)}
                hasNightFlight={bestQualityResult.hasNightFlight}
                onBookFarewise={handleFarewiseBooking}
              />
            </div>
          )}
          {!isSearching && (!bestQualityResult || (onlyBusinessClass && bestQualityResult.travelClass !== 'BUSINESS')) && (
            <Card><CardContent className="pt-4 text-sm text-muted-foreground">
              <strong>{t.beste}:</strong> {language === 'da'
                ? 'Ingen separat rejseplan fundet, der opfylder kriterierne.'
                : 'Ingen separat reiseplan funnet som oppfyller kriteriene.'}
            </CardContent></Card>
          )}

          {/* Kortere Oslo-mellomlanding: fant en bedre Beste-rute, men avvist pga. for kort Oslo-mellomlanding */}
          {shortOsloLayoverBestQuality && (
            <div className="rounded-md border border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20 p-3 space-y-3">
              <button
                onClick={() => setShowShortOsloBestQuality(v => !v)}
                className="flex items-center gap-2 w-full text-left text-sm text-amber-800 dark:text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="flex-1">
                  {language === 'da'
                    ? `${t.beste}: Der findes en rute med ${flightAirlines(shortOsloLayoverBestQuality, language)}, men mellemlandingen i Oslo er for kort. Vil du se den?`
                    : `${t.beste}: Det finnes en rute med ${flightAirlines(shortOsloLayoverBestQuality, language)}, men mellomlandingen i Oslo er for kort. Vil du se den?`}
                </span>
                <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${showShortOsloBestQuality ? 'rotate-180' : ''}`} />
              </button>
              {showShortOsloBestQuality && (
                <FlightResultCard
                  flight={shortOsloLayoverBestQuality}
                  language={language}
                  translations={t}
                  formatTime={formatTime}
                  formatDate={formatDate}
                  formatDuration={formatDuration}
                  onSave={saveToPowerPointSingle}
                  title={t.beste}
                  childrenCount={parseInt(children)}
                  hasNightFlight={shortOsloLayoverBestQuality.hasNightFlight}
                  onBookFarewise={handleFarewiseBooking}
                />
              )}
            </div>
          )}

          {/* PREFERRED AIRLINE: Best by Quality */}
          {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.bestQuality && (!onlyBusinessClass || preferredAirlineResults.bestQuality.travelClass === 'BUSINESS') && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Trophy className="h-5 w-5 text-blue-500" />
                <div>
                  <h3 className="font-semibold text-foreground">{preferredAirlineResults.bestQuality.recommendReason}</h3>
                  <p className="text-xs text-muted-foreground">{bestQualityDesc}</p>
                </div>
              </div>
              <FlightResultCard
                flight={preferredAirlineResults.bestQuality}
                language={language}
                translations={t}
                formatTime={formatTime}
                formatDate={formatDate}
                formatDuration={formatDuration}
                onSave={saveToPowerPointSingle}
                title={preferredAirlineResults.bestQuality.recommendReason || t.beste}
                childrenCount={parseInt(children)}
                hasNightFlight={preferredAirlineResults.bestQuality.hasNightFlight}
                onBookFarewise={handleFarewiseBooking}
              />
            </div>
          )}

          {/* NO PREFERRED AIRLINE RESULTS for quality category */}
          {usePreferredAirline && selectedAirlines.length > 0 && hasSearched && !preferredAirlineResults.bestQuality && (
            <Card className="border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                  <p className="text-sm text-amber-800 dark:text-amber-200">
                    {language === "no" 
                      ? `Ingen ruter funnet for ${t.beste} med ${selectedAirlines.map(c => airlineNames[c]).join(', ')}`
                      : `Ingen ruter fundet for ${t.beste} med ${selectedAirlines.map(c => airlineNames[c]).join(', ')}`
                    }
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {/* CATEGORY 3: Cheapest itinerary, distinct from both other categories */}
          {cheapestExtendedResult && (!onlyBusinessClass || cheapestExtendedResult.travelClass === 'BUSINESS') && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <TrendingDown className="h-5 w-5 text-green-500" />
                <div>
                  <h3 className="font-semibold text-foreground">{t.cheapest}</h3>
                  <p className="text-xs text-muted-foreground">{cheapestExtendedDesc}</p>
                  {cheapestOverlapCategory && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                      {language === 'da'
                        ? `⚠ ${cheapestOverlapCategory === 'bestAndCheapest' ? 'Bedste og billigste' : 'Bedste'} er også billigst – viser næstbilligste unikke rejseplan.`
                        : `⚠ ${cheapestOverlapCategory === 'bestAndCheapest' ? 'Beste og billigste' : 'Beste'} er også billigst – viser nest billigste unike reiseplan.`}
                    </p>
                  )}
                </div>
              </div>
              <FlightResultCard
                flight={cheapestExtendedResult}
                language={language}
                translations={t}
                formatTime={formatTime}
                formatDate={formatDate}
                formatDuration={formatDuration}
                onSave={saveToPowerPointSingle}
                title={t.cheapest}
                childrenCount={parseInt(children)}
                hasNightFlight={cheapestExtendedResult.hasNightFlight}
                sameAs={getSameFlightLabel(cheapestExtendedResult, [
                  { label: t.bestAndCheapest, flight: mainResults.bestAndCheapest },
                  { label: t.beste, flight: bestQualityResult },
                ])}
                onBookFarewise={handleFarewiseBooking}
              />
            </div>
          )}
          {!isSearching && (!cheapestExtendedResult || (onlyBusinessClass && cheapestExtendedResult.travelClass !== 'BUSINESS')) && (
            <Card><CardContent className="pt-4 text-sm text-muted-foreground">
              <strong>{t.cheapest}:</strong> {language === 'da'
                ? 'Ingen unik rejseplan fundet inden for søgeresultaterne.'
                : 'Ingen unik reiseplan funnet blant søkeresultatene.'}
            </CardContent></Card>
          )}

          {/* PREFERRED AIRLINE: Cheapest Extended */}
          {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.cheapestExtended && (!onlyBusinessClass || preferredAirlineResults.cheapestExtended.travelClass === 'BUSINESS') && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <TrendingDown className="h-5 w-5 text-blue-500" />
                <div>
                  <h3 className="font-semibold text-foreground">{preferredAirlineResults.cheapestExtended.recommendReason}</h3>
                  <p className="text-xs text-muted-foreground">{cheapestExtendedDesc}</p>
                </div>
              </div>
              <FlightResultCard
                flight={preferredAirlineResults.cheapestExtended}
                language={language}
                translations={t}
                formatTime={formatTime}
                formatDate={formatDate}
                formatDuration={formatDuration}
                onSave={saveToPowerPointSingle}
                title={preferredAirlineResults.cheapestExtended.recommendReason || t.cheapest}
                childrenCount={parseInt(children)}
                hasNightFlight={preferredAirlineResults.cheapestExtended.hasNightFlight}
                onBookFarewise={handleFarewiseBooking}
              />
            </div>
          )}

          {/* NO PREFERRED AIRLINE RESULTS for cheapest extended category */}
          {usePreferredAirline && selectedAirlines.length > 0 && hasSearched && !preferredAirlineResults.cheapestExtended && (
            <Card className="border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                  <p className="text-sm text-amber-800 dark:text-amber-200">
                    {language === "no" 
                      ? `Ingen ruter funnet for ${t.cheapest} med ${selectedAirlines.map(c => airlineNames[c]).join(', ')}`
                      : `Ingen ruter fundet for ${t.cheapest} med ${selectedAirlines.map(c => airlineNames[c]).join(', ')}`
                    }
                  </p>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* FLEXIBLE DATE RESULT */}
      {flexibleResult && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5 text-primary" />
            <div>
              <h3 className="font-semibold text-foreground">{t.cheaperFlexible}</h3>
              {flexibleResult.searchDate && (
                <p className="text-xs text-muted-foreground">
                  Avreise: {format(new Date(flexibleResult.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={flexibleResult}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={t.cheaperFlexible}
            childrenCount={parseInt(children)}
            hasNightFlight={flexibleResult.hasNightFlight}
            sameAs={getSameFlightLabel(flexibleResult, [
              { label: t.bestAndCheapest, flight: mainResults.bestAndCheapest },
              { label: t.beste, flight: bestQualityResult },
              { label: t.cheapest, flight: cheapestExtendedResult },
            ])}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}

      {/* PREFERRED AIRLINE: Flexible Date Result */}
      {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.flexible && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5 text-blue-500" />
            <div>
              <h3 className="font-semibold text-foreground">{preferredAirlineResults.flexible.recommendReason}</h3>
              {preferredAirlineResults.flexible.searchDate && (
                <p className="text-xs text-muted-foreground">
                  Avreise: {format(new Date(preferredAirlineResults.flexible.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={preferredAirlineResults.flexible}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={preferredAirlineResults.flexible.recommendReason || t.cheaperFlexible}
            childrenCount={parseInt(children)}
            hasNightFlight={preferredAirlineResults.flexible.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}

      {/* ADD NIGHTS RESULT */}
      {addNightsResult && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-primary" />
            <div>
              <h3 className="font-semibold text-foreground">
                {t.cheaperExtended} {Math.abs(addNightsResult.nightsDiff || 0)} {t.extraNights}
              </h3>
              <p className="text-xs text-muted-foreground">
                Lengre opphold (+{Math.abs(addNightsResult.nightsDiff || 0)} netter)
              </p>
            </div>
          </div>
          <FlightResultCard
            flight={addNightsResult}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={`${t.cheaperExtended} ${Math.abs(addNightsResult.nightsDiff || 0)} ${t.extraNights}`}
            childrenCount={parseInt(children)}
            hasNightFlight={addNightsResult.hasNightFlight}
            sameAs={getSameFlightLabel(addNightsResult, [
              { label: t.bestAndCheapest, flight: mainResults.bestAndCheapest },
              { label: t.beste, flight: bestQualityResult },
              { label: t.cheapest, flight: cheapestExtendedResult },
              { label: t.cheaperFlexible, flight: flexibleResult },
            ])}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}

      {/* REMOVE NIGHTS RESULT */}
      {removeNightsResult && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-primary" />
            <div>
              <h3 className="font-semibold text-foreground">
                {t.cheaperExtended} {Math.abs(removeNightsResult.nightsDiff || 0)} {t.fewerNights}
              </h3>
              <p className="text-xs text-muted-foreground">
                Kortere opphold (-{Math.abs(removeNightsResult.nightsDiff || 0)} netter)
              </p>
            </div>
          </div>
          <FlightResultCard
            flight={removeNightsResult}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={`${t.cheaperExtended} ${Math.abs(removeNightsResult.nightsDiff || 0)} ${t.fewerNights}`}
            childrenCount={parseInt(children)}
            hasNightFlight={removeNightsResult.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}

      {/* PREFERRED AIRLINE: Add Nights Result */}
      {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.addNights && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-blue-500" />
            <div>
              <h3 className="font-semibold text-foreground">
                {preferredAirlineResults.addNights.recommendReason} {Math.abs(preferredAirlineResults.addNights.nightsDiff || 0)} {t.extraNights}
              </h3>
              <p className="text-xs text-muted-foreground">
                Lengre opphold (+{Math.abs(preferredAirlineResults.addNights.nightsDiff || 0)} netter)
              </p>
            </div>
          </div>
          <FlightResultCard
            flight={preferredAirlineResults.addNights}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={preferredAirlineResults.addNights.recommendReason || t.cheaperExtended}
            childrenCount={parseInt(children)}
            hasNightFlight={preferredAirlineResults.addNights.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}

      {/* PREFERRED AIRLINE: Remove Nights Result */}
      {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.removeNights && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-blue-500" />
            <div>
              <h3 className="font-semibold text-foreground">
                {preferredAirlineResults.removeNights.recommendReason} {Math.abs(preferredAirlineResults.removeNights.nightsDiff || 0)} {t.fewerNights}
              </h3>
              <p className="text-xs text-muted-foreground">
                Kortere opphold (-{Math.abs(preferredAirlineResults.removeNights.nightsDiff || 0)} netter)
              </p>
            </div>
          </div>
          <FlightResultCard
            flight={preferredAirlineResults.removeNights}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={preferredAirlineResults.removeNights.recommendReason || t.cheaperExtended}
            childrenCount={parseInt(children)}
            hasNightFlight={preferredAirlineResults.removeNights.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}

      {/* DATE INTERVAL RESULT */}
      {dateIntervalResult && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5 text-primary" />
            <div>
              <h3 className="font-semibold text-foreground">{t.bestAndCheapest}</h3>
              {dateIntervalResult.searchDate && (
                <p className="text-xs text-muted-foreground">
                  {language === 'da' ? 'Afrejse' : 'Avreise'}: {format(new Date(dateIntervalResult.searchDate), "dd.MM.yyyy")}
                </p>
              )}
              <p className="text-xs text-muted-foreground mt-0.5">
                {language === 'da' ? 'Søgt' : 'Søkte'}: {departure} → {destination} / {returnFrom} → {returnTo}
              </p>
            </div>
          </div>
          <FlightResultCard
            flight={dateIntervalResult}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={t.bestAndCheapest}
            childrenCount={parseInt(children)}
            hasNightFlight={dateIntervalResult.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
          
          {/* Alternative dates button and list */}
          {intervalAlternatives.length > 1 && (
            <div className="space-y-2">
              <Button
                variant="outline"
                onClick={() => setShowIntervalAlternatives(!showIntervalAlternatives)}
                className="w-full flex items-center justify-between gap-2"
              >
                <span className="text-sm">
                  {showIntervalAlternatives 
                    ? (language === 'da' ? 'Skjul alle datoer' : 'Skjul alle datoer')
                    : (language === 'da' 
                      ? `Vis alle ${intervalAlternatives.length - 1} andre datoer i perioden`
                      : `Vis alle ${intervalAlternatives.length - 1} andre datoer i perioden`)
                  }
                </span>
                <ChevronDown className={`h-4 w-4 transition-transform ${showIntervalAlternatives ? 'rotate-180' : ''}`} />
              </Button>
              
              {showIntervalAlternatives && (
                <Card className="border-border/50 bg-muted/20">
                  <CardContent className="pt-4 pb-4">
                    <div className="space-y-2">
                      <h4 className="text-sm font-semibold text-muted-foreground mb-3">
                        {language === 'da' ? 'Alle datoer i perioden' : 'Alle datoer i perioden'}
                      </h4>
                      {intervalAlternatives.map((alt, idx) => (
                        <div key={idx} className="rounded-md border border-border/30 overflow-hidden">
                          <div
                            className="flex items-center justify-between py-2 px-3 bg-background/50 hover:bg-background/80 transition-colors cursor-pointer"
                            onClick={() => setExpandedIntervalIdx(expandedIntervalIdx === idx ? null : idx)}
                          >
                            <span className="text-sm font-medium">
                              {format(new Date(alt.departureDate), 'dd')} – {format(new Date(alt.returnDate), 'dd MMMM', { locale: language === 'da' ? daFns : nbFns })}
                            </span>
                            <span className="text-sm text-muted-foreground">
                              {alt.airline}
                            </span>
                            <div className="flex items-center gap-2">
                              <AlternativePrice flight={alt.flight} language={language} />
                              <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${expandedIntervalIdx === idx ? 'rotate-180' : ''}`} />
                            </div>
                          </div>
                          {expandedIntervalIdx === idx && (
                            <div className="border-t border-border/30 p-3 bg-muted/10">
                              <FlightResultCard
                                flight={alt.flight}
                                language={language}
                                translations={t}
                                formatTime={formatTime}
                                formatDate={formatDate}
                                formatDuration={formatDuration}
                                onSave={saveToPowerPointSingle}
                                title={`${format(new Date(alt.departureDate), 'dd')}–${format(new Date(alt.returnDate), 'dd MMMM', { locale: language === 'da' ? daFns : nbFns })}`}
                                childrenCount={parseInt(children)}
                                hasNightFlight={alt.flight.hasNightFlight}
                                onBookFarewise={handleFarewiseBooking}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </div>
      )}

      {/* EXTENDED INTERVAL: Beste */}
      {intervalBesteResult.best && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Trophy className="h-5 w-5 text-amber-500" />
            <div>
              <h3 className="font-semibold text-foreground">{t.beste} ({language === 'da' ? 'Intervall' : 'Intervall'})</h3>
              {intervalBesteResult.best.searchDate && (
                <p className="text-xs text-muted-foreground">
                  {language === 'da' ? 'Afrejse' : 'Avreise'}: {format(new Date(intervalBesteResult.best.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={intervalBesteResult.best}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={t.beste}
            childrenCount={parseInt(children)}
            hasNightFlight={intervalBesteResult.best.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
          {intervalBesteResult.alternatives.length > 1 && (
            <div className="space-y-2">
              <Button variant="outline" onClick={() => setShowIntervalBesteAlts(!showIntervalBesteAlts)} className="w-full flex items-center justify-between gap-2">
                <span className="text-sm">{showIntervalBesteAlts ? (language === 'da' ? 'Skjul alle datoer' : 'Skjul alle datoer') : `${language === 'da' ? 'Vis alle' : 'Vis alle'} ${intervalBesteResult.alternatives.length - 1} ${language === 'da' ? 'andre datoer' : 'andre datoer'}`}</span>
                <ChevronDown className={`h-4 w-4 transition-transform ${showIntervalBesteAlts ? 'rotate-180' : ''}`} />
              </Button>
              {showIntervalBesteAlts && (
                <Card className="border-border/50 bg-muted/20"><CardContent className="pt-4 pb-4"><div className="space-y-2">
                  {intervalBesteResult.alternatives.map((alt, idx) => (
                    <div key={idx} className="rounded-md border border-border/30 overflow-hidden">
                      <div className="flex items-center justify-between py-2 px-3 bg-background/50 hover:bg-background/80 transition-colors cursor-pointer" onClick={() => setExpandedIntervalBesteIdx(expandedIntervalBesteIdx === idx ? null : idx)}>
                        <span className="text-sm font-medium">{format(new Date(alt.departureDate), 'dd')} – {format(new Date(alt.returnDate), 'dd MMMM', { locale: language === 'da' ? daFns : nbFns })}</span>
                        <span className="text-sm text-muted-foreground">{alt.airline}</span>
                        <div className="flex items-center gap-2">
                          <AlternativePrice flight={alt.flight} language={language} />
                          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${expandedIntervalBesteIdx === idx ? 'rotate-180' : ''}`} />
                        </div>
                      </div>
                      {expandedIntervalBesteIdx === idx && (
                        <div className="border-t border-border/30 p-3 bg-muted/10">
                          <FlightResultCard flight={alt.flight} language={language} translations={t} formatTime={formatTime} formatDate={formatDate} formatDuration={formatDuration} onSave={saveToPowerPointSingle} title={t.beste} childrenCount={parseInt(children)} hasNightFlight={alt.flight.hasNightFlight} onBookFarewise={handleFarewiseBooking} />
                        </div>
                      )}
                    </div>
                  ))}
                </div></CardContent></Card>
              )}
            </div>
          )}
        </div>
      )}

      {/* EXTENDED INTERVAL: Billigste */}
      {intervalBilligsteResult.best && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-green-500" />
            <div>
              <h3 className="font-semibold text-foreground">{t.cheapest} ({language === 'da' ? 'Intervall' : 'Intervall'})</h3>
              {intervalBilligsteResult.best.searchDate && (
                <p className="text-xs text-muted-foreground">
                  {language === 'da' ? 'Afrejse' : 'Avreise'}: {format(new Date(intervalBilligsteResult.best.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={intervalBilligsteResult.best}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={t.cheapest}
            childrenCount={parseInt(children)}
            hasNightFlight={intervalBilligsteResult.best.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
          {intervalBilligsteResult.alternatives.length > 1 && (
            <div className="space-y-2">
              <Button variant="outline" onClick={() => setShowIntervalBilligsteAlts(!showIntervalBilligsteAlts)} className="w-full flex items-center justify-between gap-2">
                <span className="text-sm">{showIntervalBilligsteAlts ? (language === 'da' ? 'Skjul alle datoer' : 'Skjul alle datoer') : `${language === 'da' ? 'Vis alle' : 'Vis alle'} ${intervalBilligsteResult.alternatives.length - 1} ${language === 'da' ? 'andre datoer' : 'andre datoer'}`}</span>
                <ChevronDown className={`h-4 w-4 transition-transform ${showIntervalBilligsteAlts ? 'rotate-180' : ''}`} />
              </Button>
              {showIntervalBilligsteAlts && (
                <Card className="border-border/50 bg-muted/20"><CardContent className="pt-4 pb-4"><div className="space-y-2">
                  {intervalBilligsteResult.alternatives.map((alt, idx) => (
                    <div key={idx} className="rounded-md border border-border/30 overflow-hidden">
                      <div className="flex items-center justify-between py-2 px-3 bg-background/50 hover:bg-background/80 transition-colors cursor-pointer" onClick={() => setExpandedIntervalBilligsteIdx(expandedIntervalBilligsteIdx === idx ? null : idx)}>
                        <span className="text-sm font-medium">{format(new Date(alt.departureDate), 'dd')} – {format(new Date(alt.returnDate), 'dd MMMM', { locale: language === 'da' ? daFns : nbFns })}</span>
                        <span className="text-sm text-muted-foreground">{alt.airline}</span>
                        <div className="flex items-center gap-2">
                          <AlternativePrice flight={alt.flight} language={language} />
                          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${expandedIntervalBilligsteIdx === idx ? 'rotate-180' : ''}`} />
                        </div>
                      </div>
                      {expandedIntervalBilligsteIdx === idx && (
                        <div className="border-t border-border/30 p-3 bg-muted/10">
                          <FlightResultCard flight={alt.flight} language={language} translations={t} formatTime={formatTime} formatDate={formatDate} formatDuration={formatDuration} onSave={saveToPowerPointSingle} title={t.cheapest} childrenCount={parseInt(children)} hasNightFlight={alt.flight.hasNightFlight} onBookFarewise={handleFarewiseBooking} />
                        </div>
                      )}
                    </div>
                  ))}
                </div></CardContent></Card>
              )}
            </div>
          )}
        </div>
      )}

      {/* EXTENDED INTERVAL: B&B med ekstra netter */}
      {intervalAddNightsResult.best && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-purple-500" />
            <div>
              <h3 className="font-semibold text-foreground">
                {t.bestAndCheapest} + {intervalAddNightsResult.best.nightsDiff} {language === 'da' ? 'ekstra nætter' : 'ekstra netter'} ({language === 'da' ? 'Intervall' : 'Intervall'})
              </h3>
              {intervalAddNightsResult.best.searchDate && (
                <p className="text-xs text-muted-foreground">
                  {language === 'da' ? 'Afrejse' : 'Avreise'}: {format(new Date(intervalAddNightsResult.best.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={intervalAddNightsResult.best}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={`${t.bestAndCheapest} +${intervalAddNightsResult.best.nightsDiff}n`}
            childrenCount={parseInt(children)}
            hasNightFlight={intervalAddNightsResult.best.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
          {intervalAddNightsResult.alternatives.length > 1 && (
            <div className="space-y-2">
              <Button variant="outline" onClick={() => setShowIntervalAddNightsAlts(!showIntervalAddNightsAlts)} className="w-full flex items-center justify-between gap-2">
                <span className="text-sm">{showIntervalAddNightsAlts ? (language === 'da' ? 'Skjul alle datoer' : 'Skjul alle datoer') : `${language === 'da' ? 'Vis alle' : 'Vis alle'} ${intervalAddNightsResult.alternatives.length - 1} ${language === 'da' ? 'andre datoer' : 'andre datoer'}`}</span>
                <ChevronDown className={`h-4 w-4 transition-transform ${showIntervalAddNightsAlts ? 'rotate-180' : ''}`} />
              </Button>
              {showIntervalAddNightsAlts && (
                <Card className="border-border/50 bg-muted/20"><CardContent className="pt-4 pb-4"><div className="space-y-2">
                  {intervalAddNightsResult.alternatives.map((alt, idx) => (
                    <div key={idx} className="rounded-md border border-border/30 overflow-hidden">
                      <div className="flex items-center justify-between py-2 px-3 bg-background/50 hover:bg-background/80 transition-colors cursor-pointer" onClick={() => setExpandedIntervalAddNightsIdx(expandedIntervalAddNightsIdx === idx ? null : idx)}>
                        <span className="text-sm font-medium">{format(new Date(alt.departureDate), 'dd')} – {format(new Date(alt.returnDate), 'dd MMMM', { locale: language === 'da' ? daFns : nbFns })}</span>
                        <span className="text-sm text-muted-foreground">{alt.airline}</span>
                        <div className="flex items-center gap-2">
                          <AlternativePrice flight={alt.flight} language={language} />
                          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${expandedIntervalAddNightsIdx === idx ? 'rotate-180' : ''}`} />
                        </div>
                      </div>
                      {expandedIntervalAddNightsIdx === idx && (
                        <div className="border-t border-border/30 p-3 bg-muted/10">
                          <FlightResultCard flight={alt.flight} language={language} translations={t} formatTime={formatTime} formatDate={formatDate} formatDuration={formatDuration} onSave={saveToPowerPointSingle} title={`${t.bestAndCheapest} +${alt.flight.nightsDiff}n`} childrenCount={parseInt(children)} hasNightFlight={alt.flight.hasNightFlight} onBookFarewise={handleFarewiseBooking} />
                        </div>
                      )}
                    </div>
                  ))}
                </div></CardContent></Card>
              )}
            </div>
          )}
        </div>
      )}

      {/* EXTENDED INTERVAL: B&B med færre netter */}
      {intervalRemoveNightsResult.best && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-orange-500" />
            <div>
              <h3 className="font-semibold text-foreground">
                {t.bestAndCheapest} {intervalRemoveNightsResult.best.nightsDiff} {language === 'da' ? 'færre nætter' : 'færre netter'} ({language === 'da' ? 'Intervall' : 'Intervall'})
              </h3>
              {intervalRemoveNightsResult.best.searchDate && (
                <p className="text-xs text-muted-foreground">
                  {language === 'da' ? 'Afrejse' : 'Avreise'}: {format(new Date(intervalRemoveNightsResult.best.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={intervalRemoveNightsResult.best}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={`${t.bestAndCheapest} ${intervalRemoveNightsResult.best.nightsDiff}n`}
            childrenCount={parseInt(children)}
            hasNightFlight={intervalRemoveNightsResult.best.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
          {intervalRemoveNightsResult.alternatives.length > 1 && (
            <div className="space-y-2">
              <Button variant="outline" onClick={() => setShowIntervalRemoveNightsAlts(!showIntervalRemoveNightsAlts)} className="w-full flex items-center justify-between gap-2">
                <span className="text-sm">{showIntervalRemoveNightsAlts ? (language === 'da' ? 'Skjul alle datoer' : 'Skjul alle datoer') : `${language === 'da' ? 'Vis alle' : 'Vis alle'} ${intervalRemoveNightsResult.alternatives.length - 1} ${language === 'da' ? 'andre datoer' : 'andre datoer'}`}</span>
                <ChevronDown className={`h-4 w-4 transition-transform ${showIntervalRemoveNightsAlts ? 'rotate-180' : ''}`} />
              </Button>
              {showIntervalRemoveNightsAlts && (
                <Card className="border-border/50 bg-muted/20"><CardContent className="pt-4 pb-4"><div className="space-y-2">
                  {intervalRemoveNightsResult.alternatives.map((alt, idx) => (
                    <div key={idx} className="rounded-md border border-border/30 overflow-hidden">
                      <div className="flex items-center justify-between py-2 px-3 bg-background/50 hover:bg-background/80 transition-colors cursor-pointer" onClick={() => setExpandedIntervalRemoveNightsIdx(expandedIntervalRemoveNightsIdx === idx ? null : idx)}>
                        <span className="text-sm font-medium">{format(new Date(alt.departureDate), 'dd')} – {format(new Date(alt.returnDate), 'dd MMMM', { locale: language === 'da' ? daFns : nbFns })}</span>
                        <span className="text-sm text-muted-foreground">{alt.airline}</span>
                        <div className="flex items-center gap-2">
                          <AlternativePrice flight={alt.flight} language={language} />
                          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${expandedIntervalRemoveNightsIdx === idx ? 'rotate-180' : ''}`} />
                        </div>
                      </div>
                      {expandedIntervalRemoveNightsIdx === idx && (
                        <div className="border-t border-border/30 p-3 bg-muted/10">
                          <FlightResultCard flight={alt.flight} language={language} translations={t} formatTime={formatTime} formatDate={formatDate} formatDuration={formatDuration} onSave={saveToPowerPointSingle} title={`${t.bestAndCheapest} ${alt.flight.nightsDiff}n`} childrenCount={parseInt(children)} hasNightFlight={alt.flight.hasNightFlight} onBookFarewise={handleFarewiseBooking} />
                        </div>
                      )}
                    </div>
                  ))}
                </div></CardContent></Card>
              )}
            </div>
          )}
        </div>
      )}

      {/* PREFERRED AIRLINE: Date Interval Result */}
      {usePreferredAirline && selectedAirlines.length > 0 && preferredAirlineResults.dateInterval && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5 text-blue-500" />
            <div>
              <h3 className="font-semibold text-foreground">
                {preferredAirlineResults.dateInterval.recommendReason}
              </h3>
              {preferredAirlineResults.dateInterval.searchDate && (
                <p className="text-xs text-muted-foreground">
                  Avreise: {format(new Date(preferredAirlineResults.dateInterval.searchDate), "dd.MM.yyyy")}
                </p>
              )}
            </div>
          </div>
          <FlightResultCard
            flight={preferredAirlineResults.dateInterval}
            language={language}
            translations={t}
            formatTime={formatTime}
            formatDate={formatDate}
            formatDuration={formatDuration}
            onSave={saveToPowerPointSingle}
            title={preferredAirlineResults.dateInterval.recommendReason || t.bestAndCheapest}
            childrenCount={parseInt(children)}
            hasNightFlight={preferredAirlineResults.dateInterval.hasNightFlight}
            onBookFarewise={handleFarewiseBooking}
          />
        </div>
      )}



      {hasSearched && !mainResults.bestAndCheapest && !bestQualityResult && !cheapestExtendedResult && !dateIntervalResult && !isSearching && !error && (
        <Card className="border-border/50 bg-muted/20">
          <CardContent className="pt-6">
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <AlertCircle className="h-6 w-6 text-amber-500 flex-shrink-0 mt-0.5" />
                <div className="space-y-2">
                  <h3 className="font-semibold text-foreground text-lg">{t.noFlightsFound}</h3>
                  <p className="text-sm text-muted-foreground">
                    {noMainResultsCriteria}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {t.onlyLongerFlights}
                  </p>
                  <p className="text-sm font-medium text-foreground mt-3">
                    💡 {t.tryExtendingSearch}
                  </p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
    </TooltipProvider>
  );
}
