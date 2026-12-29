# Skimra

## GitHub description

A small programming language for sign-ups, bookings and club apps. One file holds the data, roles, rules and screens. Input is protected by default. The compiler checks how the app uses it against the purposes you write. Early version. Do not use in production.

## Short introduction

When kick-off moves, the organiser needs a phone number. Parents need the new time. Skimra is a small programming language that lets you write that distinction into an app. The form, the reason for collecting a number and the roles that can see it all fit in one file. If AI writes the file, you can still check those decisions yourself.

## For developers

What happens if a change puts a team leader’s phone number on a public fixture list?

In a small Skimra app, the compiler stopped that change with this message.

> P006: number is protected, so a screen for anyone cannot read it.

Skimra treats input as protected unless a field is marked `public`. A purpose names the fields, the reason and, in an app with roles, who can use them. Run `skimra contract` on the file to see where the values appear.

Start there when reviewing a change made by AI. Read the open fields too. A team name box can still contain a person’s name.

The checker has tests, but no proof that it catches every case. It cannot judge whether a purpose is lawful. This is an early version. Do not use it in production.

## För föreningar

Arbetsdagen är flyttad. Vem behöver Astrids telefonnummer?

Den som ska ringa behöver numret. Alla andra behöver veta när passet börjar och var de ska vara.

Det är ett exempel från Arbetsdag, en exempelapp för föreningar som ordnar en dag då många hjälps åt. I appen kan alla med länken se schemat. Arrangören och funktionärerna kommer åt kontaktuppgifterna med kod.

Appen är byggd i Skimra, ett nytt programmeringsspråk. I samma fil som formuläret står det varför numret behövs och vilka som får se det. Det går att läsa även om en AI har skrivit koden.

Skimra är fortfarande under utveckling. Föreningen behöver själv ta ställning till vilka uppgifter den får samla in och vem som behöver dem.
