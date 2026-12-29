# Transcript Refiner

Fixes what speech-to-text misheard in a WebVTT transcript, with the user's own configured model
(through the host's `ai.complete` — this plugin holds no credentials). The refinement itself is
[`Pulsa`](https://www.nuget.org/packages/Pulsa): every segment and timing
is kept, a meaningless segment becomes `[unclear]`, and a correction that changes too much, changes
a number or turns a yes into a no is not applied but listed as rejected, with the original.

Tool: `refine_transcript(path, outputPath, changesPath, glossaryPath?)`.

## Build

1. Publish the .NET host (Native AOT; needs the MSVC build tools and `vswhere.exe` on `PATH`):

   ```
   dotnet publish src/TranscriptRefiner.PluginHost -c Release -r win-x64 --self-contained -p:PublishAot=true -o bin
   ```

2. Tests: `dotnet test src/TranscriptRefiner.PluginHost.Tests`.

## Checking a published host

The unit tests run on the JIT with reflection enabled, so they cannot see a failure that only exists in the NativeAOT executable (for example a
reflection-based JSON call). After re-publishing `bin/TranscriptRefiner.PluginHost.exe`, run `node --test plugins/transcript-refiner/host-smoke.test.js` from the
repository root: it sends real requests to the published executable over its stdio protocol (Windows only; skipped elsewhere).
