#include "PluginEditor.h"
#include "LFOLensBinaryData.h"
#include <array>
#include <cstring>

namespace
{
/** Normalizes requested asset URLs from WebView into embedded zip keys. */
juce::String normalizeAssetPath (juce::String rawPath)
{
    rawPath = rawPath.replaceCharacter ('\\', '/');

    const int queryPos = rawPath.indexOfChar ('?');
    if (queryPos >= 0)
        rawPath = rawPath.substring (0, queryPos);

    const int hashPos = rawPath.indexOfChar ('#');
    if (hashPos >= 0)
        rawPath = rawPath.substring (0, hashPos);

    while (rawPath.startsWith ("./"))
        rawPath = rawPath.substring (2);

    while (rawPath.startsWithChar ('/'))
        rawPath = rawPath.substring (1);

    if (rawPath.isEmpty())
        return "index.html";

    return rawPath;
}
} // namespace

/** Creates host metadata injected into window.__JUCE__.initialisationData.lfoLensHost. */
juce::var LFOLensAudioProcessorEditor::createHostInfoVar()
{
    auto* obj = new juce::DynamicObject();
    obj->setProperty ("nativeHost", true);
    obj->setProperty ("manufacturer", "Daz Corp");
    obj->setProperty ("pluginName", "LFO Lens");
#if JUCE_MAC
    obj->setProperty ("platform", "macOS");
#elif JUCE_WINDOWS
    obj->setProperty ("platform", "Windows");
#else
    obj->setProperty ("platform", "Linux");
#endif
    return juce::var (obj);
}

/** Configures the JUCE 8 WebView resource provider and native event bridge. */
juce::WebBrowserComponent::Options LFOLensAudioProcessorEditor::createWebViewOptions (
    LFOLensAudioProcessorEditor& editor)
{
    auto options = juce::WebBrowserComponent::Options {}
                       .withNativeIntegrationEnabled()
                       .withInitialisationData ("lfoLensHost", createHostInfoVar())
                       .withResourceProvider (
                           [&editor] (const juce::String& url)
                           {
                               return editor.getResource (url);
                           })
                       .withEventListener (
                           "lfoLensRequest",
                           [&editor] (const juce::var& message)
                           {
                               editor.handleWebRequest (message);
                           })
                       .withEventListener (
                           "lfoLensModFrame",
                           [&editor] (const juce::var& message)
                           {
                               editor.handleModFrame (message);
                           });

#if JUCE_WINDOWS
    const auto userDataDir = juce::File::getSpecialLocation (juce::File::tempDirectory)
                                 .getChildFile ("DazCorp_LFOLens_WebView2");
    options = options.withBackend (juce::WebBrowserComponent::Options::Backend::webview2)
                  .withWinWebView2Options (
                      juce::WebBrowserComponent::Options::WinWebView2 {}
                          .withUserDataFolder (userDataDir)
                          .withStatusBarDisabled());
#endif

    return options;
}

LFOLensAudioProcessorEditor::LFOLensAudioProcessorEditor (LFOLensAudioProcessor& processorRef)
    : AudioProcessorEditor (&processorRef),
      audioProcessor (processorRef),
      assetCache (loadEmbeddedWebAssets()),
      webView (createWebViewOptions (*this))
{
    addAndMakeVisible (webView);
    webView.goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    setResizable (true, true);
    setResizeLimits (960, 680, 1920, 1280);
    setSize (1280, 880);

    startTimer (33);
}

LFOLensAudioProcessorEditor::~LFOLensAudioProcessorEditor()
{
    stopTimer();
}

/** Pushes live BPM, stereo VU meters, and incoming MIDI CC events to the WebView at ~30Hz. */
void LFOLensAudioProcessorEditor::timerCallback()
{
    if (! pageReady)
        return;

    auto* payload = new juce::DynamicObject();
    payload->setProperty ("bpm", audioProcessor.getHostBpm());
    payload->setProperty ("vuLeft", static_cast<double> (audioProcessor.getVuLeft()));
    payload->setProperty ("vuRight", static_cast<double> (audioProcessor.getVuRight()));
    payload->setProperty ("peakLeft", audioProcessor.getPeakLeft());
    payload->setProperty ("peakRight", audioProcessor.getPeakRight());

    const auto midiSnap = audioProcessor.getLastIncomingMidi();
    if (midiSnap.seq != lastForwardedMidiSeq)
    {
        lastForwardedMidiSeq = midiSnap.seq;
        auto* midiObj = new juce::DynamicObject();
        midiObj->setProperty ("seq", static_cast<int> (midiSnap.seq));
        midiObj->setProperty ("channel", midiSnap.channel);
        midiObj->setProperty ("cc", midiSnap.cc);
        midiObj->setProperty ("value", midiSnap.value);
        payload->setProperty ("incomingMidi", juce::var (midiObj));
    }

    webView.emitEventIfBrowserIsVisible ("lfoLensTelemetry", juce::var (payload));
}

/** Sends a structured RPC response back to the WebView. */
void LFOLensAudioProcessorEditor::sendResponse (const juce::var& requestId,
                                                bool ok,
                                                const juce::var& data,
                                                const juce::String& error)
{
    auto* resp = new juce::DynamicObject();
    resp->setProperty ("requestId", requestId);
    resp->setProperty ("ok", ok);
    resp->setProperty ("data", data);
    if (error.isNotEmpty())
        resp->setProperty ("error", error);

    webView.emitEventIfBrowserIsVisible ("lfoLensResponse", juce::var (resp));
}

/** Handles WebView RPC commands (ready, setDspConfig, triggerCcPulse, setManualCc). */
void LFOLensAudioProcessorEditor::handleWebRequest (const juce::var& message)
{
    if (! message.isObject())
        return;

    const auto requestId = message.getProperty ("requestId", {});
    const auto action = message.getProperty ("action", "").toString();
    const auto payload = message.getProperty ("payload", {});

    if (action == "ready")
    {
        pageReady = true;
        auto* data = new juce::DynamicObject();
        data->setProperty ("hostInfo", createHostInfoVar());
        data->setProperty ("bpm", audioProcessor.getHostBpm());
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "setDspConfig")
    {
        const bool filterOn = static_cast<bool> (payload.getProperty ("filterEnabled", false));
        const int filterModeIdx = static_cast<int> (payload.getProperty ("filterMode", 0));
        const bool gateOn = static_cast<bool> (payload.getProperty ("gateEnabled", false));
        const bool panOn = static_cast<bool> (payload.getProperty ("panEnabled", false));
        const float wetDry = static_cast<float> (static_cast<double> (payload.getProperty ("wetDryMix", 1.0)));
        const float outGain = static_cast<float> (static_cast<double> (payload.getProperty ("outputGain", 0.78)));

        audioProcessor.setDspConfig (filterOn, filterModeIdx, gateOn, panOn, wetDry, outGain);
        sendResponse (requestId, true, {});
        return;
    }

    if (action == "triggerCcPulse")
    {
        const int ch = static_cast<int> (payload.getProperty ("channel", 1));
        const int cc = static_cast<int> (payload.getProperty ("cc", 74));
        audioProcessor.triggerMidiCcLearnPulse (ch, cc);
        sendResponse (requestId, true, {});
        return;
    }

    if (action == "setManualCc")
    {
        const int ch = static_cast<int> (payload.getProperty ("channel", 1));
        const int cc = static_cast<int> (payload.getProperty ("cc", 74));
        const float val = static_cast<float> (static_cast<double> (payload.getProperty ("value", 0.5)));
        audioProcessor.setManualMidiCcValue (ch, cc, val);
        sendResponse (requestId, true, {});
        return;
    }

    sendResponse (requestId, false, {}, "Unknown native action: " + action);
}

/** Applies 60fps modulated DSP values, LFO 1..6 host parameters, and outgoing MIDI CC targets. */
void LFOLensAudioProcessorEditor::handleModFrame (const juce::var& message)
{
    if (! message.isObject())
        return;

    audioProcessor.setModulatedInternalParams (
        static_cast<float> (static_cast<double> (message.getProperty ("filterCutoff", 0.56))),
        static_cast<float> (static_cast<double> (message.getProperty ("filterReso", 0.34))),
        static_cast<float> (static_cast<double> (message.getProperty ("filterDrive", 0.14))),
        static_cast<float> (static_cast<double> (message.getProperty ("gateDepth", 0.78))),
        static_cast<float> (static_cast<double> (message.getProperty ("gateFloor", 0.16))),
        static_cast<float> (static_cast<double> (message.getProperty ("panPos", 0.5))),
        static_cast<float> (static_cast<double> (message.getProperty ("panWidth", 0.82))));

    const auto lfoOutputsVar = message.getProperty ("lfoOutputs", {});
    if (lfoOutputsVar.isArray())
    {
        if (const auto* arr = lfoOutputsVar.getArray())
        {
            std::array<float, 6> outs { 0.5f, 0.5f, 0.5f, 0.5f, 0.5f, 0.5f };
            const int count = std::min (6, arr->size());
            for (int i = 0; i < count; ++i)
                outs[static_cast<size_t> (i)] = static_cast<float> (static_cast<double> ((*arr)[i]));
            audioProcessor.setHostLfoOutputs (outs);
        }
    }

    int activeSlotCount = 0;
    const auto midiTargets = message.getProperty ("midiTargets", {});
    if (midiTargets.isArray())
    {
        if (const auto* arr = midiTargets.getArray())
        {
            for (const auto& entry : *arr)
            {
                if (activeSlotCount >= LFOLensAudioProcessor::kMaxMidiCcSlots)
                    break;
                if (! entry.isObject())
                    continue;
                const int ch = static_cast<int> (entry.getProperty ("channel", 1));
                const int cc = static_cast<int> (entry.getProperty ("cc", 74));
                const float val = static_cast<float> (static_cast<double> (entry.getProperty ("value", 0.5)));
                audioProcessor.updateMidiCcSlot (activeSlotCount, true, ch, cc, val);
                ++activeSlotCount;
            }
        }
    }
    audioProcessor.clearUnusedMidiCcSlots (activeSlotCount);
}

/** Extracts the embedded Vite web UI zip archive into an in-memory map once on editor open. */
std::unordered_map<std::string, LFOLensAudioProcessorEditor::EmbeddedAsset>
LFOLensAudioProcessorEditor::loadEmbeddedWebAssets()
{
    std::unordered_map<std::string, EmbeddedAsset> cache;

    juce::MemoryInputStream zipStream (LFOLensBinaryData::web_dist_zip,
                                       static_cast<size_t> (LFOLensBinaryData::web_dist_zipSize),
                                       false);
    juce::ZipFile archive (zipStream);

    const int entryCount = archive.getNumEntries();
    for (int i = 0; i < entryCount; ++i)
    {
        const auto* entry = archive.getEntry (i);
        if (entry == nullptr || entry->filename.endsWithChar ('/'))
            continue;

        if (auto entryStream = std::unique_ptr<juce::InputStream> (archive.createStreamForEntry (i)))
        {
            juce::MemoryBlock block;
            entryStream->readIntoMemoryBlock (block);

            std::vector<std::byte> bytes (block.getSize());
            if (block.getSize() > 0)
                std::memcpy (bytes.data(), block.getData(), block.getSize());

            const auto normalized = normalizeAssetPath (entry->filename);
            const auto ext = normalized.fromLastOccurrenceOf (".", false, false).toLowerCase();

            cache.emplace (normalized.toStdString(),
                           EmbeddedAsset { std::move (bytes), getMimeTypeForExtension (ext) });
        }
    }

    return cache;
}

std::optional<juce::WebBrowserComponent::Resource> LFOLensAudioProcessorEditor::getResource (
    const juce::String& url) const
{
    const auto normalized = normalizeAssetPath (url);
    auto it = assetCache.find (normalized.toStdString());

    if (it == assetCache.end() && ! normalized.containsChar ('.'))
        it = assetCache.find ("index.html");

    if (it == assetCache.end())
        return std::nullopt;

    return juce::WebBrowserComponent::Resource { it->second.bytes, it->second.mimeType };
}

juce::String LFOLensAudioProcessorEditor::getMimeTypeForExtension (const juce::String& extension)
{
    if (extension == "html" || extension == "htm")
        return "text/html";
    if (extension == "js" || extension == "mjs")
        return "text/javascript";
    if (extension == "css")
        return "text/css";
    if (extension == "svg")
        return "image/svg+xml";
    if (extension == "png")
        return "image/png";
    if (extension == "jpg" || extension == "jpeg")
        return "image/jpeg";
    if (extension == "webp")
        return "image/webp";
    if (extension == "woff2")
        return "font/woff2";
    if (extension == "woff")
        return "font/woff";
    if (extension == "json")
        return "application/json";
    if (extension == "ico")
        return "image/x-icon";

    return "application/octet-stream";
}

void LFOLensAudioProcessorEditor::paint (juce::Graphics& g)
{
    g.fillAll (juce::Colour (0xff0a0b0e));
}

void LFOLensAudioProcessorEditor::resized()
{
    webView.setBounds (getLocalBounds());
}
