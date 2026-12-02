#include "PluginEditor.h"
#include "LFOLensBinaryData.h"
#include <cmath>
#include <cstring>

namespace
{
/** Normalizes requested asset URLs from WebView (relative or scheme-prefixed) into BinaryData asset keys. */
juce::String normalizeAssetPath (juce::String rawPath)
{
    rawPath = rawPath.replaceCharacter ('\\', '/');

    const int schemePos = rawPath.indexOf ("://");
    if (schemePos >= 0)
    {
        const int pathStart = rawPath.indexOfChar (schemePos + 3, '/');
        rawPath = pathStart >= 0 ? rawPath.substring (pathStart) : juce::String();
    }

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

/**
 * Provides an in-memory localStorage fallback if macOS AUHostingService blocks
 * sandboxed WKWebView storage access at document start.
 */
juce::String LFOLensAudioProcessorEditor::createSandboxPolyfillScript()
{
    return R"JS(
(function() {
  try {
    var k = '__lfolens_storage_probe__';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
  } catch (_err) {
    var mem = Object.create(null);
    var fallback = {
      getItem: function(key) { return Object.prototype.hasOwnProperty.call(mem, key) ? mem[key] : null; },
      setItem: function(key, val) { mem[String(key)] = String(val); },
      removeItem: function(key) { delete mem[String(key)]; },
      clear: function() { mem = Object.create(null); },
      key: function(i) { return Object.keys(mem)[i] || null; },
      get length() { return Object.keys(mem).length; }
    };
    try {
      Object.defineProperty(window, 'localStorage', { value: fallback, configurable: true });
    } catch (_e2) {}
  }
})();
)JS";
}

/**
 * Configures the JUCE 8 WebView resource provider, offline sandbox shims, native event bridge,
 * and on Windows an explicit writable WebView2 UserDataFolder in temp storage.
 */
juce::WebBrowserComponent::Options LFOLensAudioProcessorEditor::createWebViewOptions (
    LFOLensAudioProcessorEditor& editor)
{
    auto options = juce::WebBrowserComponent::Options {}
                       .withNativeIntegrationEnabled()
                       .withKeepPageLoadedWhenBrowserIsHidden()
                       .withUserScript (createSandboxPolyfillScript())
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
    // Windows WebView2 requires an explicit writable UserDataFolder inside temp storage
    // because DAW install directories (e.g. Program Files\Common Files\VST3) are read-only.
    const auto userDataDir = juce::File::getSpecialLocation (juce::File::tempDirectory)
                                 .getChildFile ("DazCorp_LFOLens_WebView2");
    userDataDir.createDirectory();

    options = options.withBackend (juce::WebBrowserComponent::Options::Backend::webview2)
                  .withWinWebView2Options (
                      juce::WebBrowserComponent::Options::WinWebView2 {}
                          .withUserDataFolder (userDataDir)
                          .withBackgroundColour (juce::Colour (0xff0a0b0e))
                          .withStatusBarDisabled()
                          .withBuiltInErrorPageDisabled());
#endif

    return options;
}

LFOLensAudioProcessorEditor::LFOLensAudioProcessorEditor (LFOLensAudioProcessor& processorRef)
    : AudioProcessorEditor (&processorRef),
      audioProcessor (processorRef),
      webView (createWebViewOptions (*this))
{
    addAndMakeVisible (webView);

    setResizable (true, true);
    setResizeLimits (880, 640, 1600, 1180);
    setSize (1080, 770);
    webView.setBounds (getLocalBounds());

    webView.goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    startTimer (33);
}

LFOLensAudioProcessorEditor::~LFOLensAudioProcessorEditor()
{
    stopTimer();
}

/** Pushes live host BPM and incoming MIDI CC events to the WebView only when changed. */
void LFOLensAudioProcessorEditor::timerCallback()
{
    if (! pageReady)
        return;

    const double bpm = audioProcessor.getHostBpm();
    const auto midiSnap = audioProcessor.getLastIncomingMidi();
    const bool bpmChanged = std::abs (bpm - lastForwardedBpm) >= 0.05;
    const bool midiChanged = midiSnap.seq != lastForwardedMidiSeq;

    if (! bpmChanged && ! midiChanged)
        return;

    lastForwardedBpm = bpm;

    auto* payload = new juce::DynamicObject();
    payload->setProperty ("bpm", bpm);

    if (midiChanged)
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

/** Handles WebView RPC commands (ready, triggerCcPulse, setManualCc). */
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

/** Applies 60fps outgoing MIDI CC modulation slot values from the WebView. */
void LFOLensAudioProcessorEditor::handleModFrame (const juce::var& message)
{
    if (! message.isObject())
        return;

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

/**
 * Loads all embedded offline UI resources directly from juce_add_binary_data (LFOLensBinaryData)
 * once per process and shares them across plugin instances with zero runtime zip extraction.
 */
const std::unordered_map<std::string, LFOLensAudioProcessorEditor::EmbeddedAsset>&
LFOLensAudioProcessorEditor::getSharedWebAssets()
{
    static const auto cache = []()
    {
        std::unordered_map<std::string, EmbeddedAsset> map;

        for (int i = 0; i < LFOLensBinaryData::namedResourceListSize; ++i)
        {
            int dataSize = 0;
            const char* rawData = LFOLensBinaryData::getNamedResource (
                LFOLensBinaryData::namedResourceList[i], dataSize);
            if (rawData == nullptr || dataSize <= 0)
                continue;

            std::vector<std::byte> bytes (static_cast<size_t> (dataSize));
            std::memcpy (bytes.data(), rawData, static_cast<size_t> (dataSize));

            const auto normalized = normalizeAssetPath (LFOLensBinaryData::originalFilenames[i]);
            const auto ext = normalized.fromLastOccurrenceOf (".", false, false).toLowerCase();

            map.emplace (normalized.toStdString(),
                         EmbeddedAsset { std::move (bytes), getMimeTypeForExtension (ext) });
        }

        // Guarantee index.html is always indexed directly even if filenames are remapped
        if (map.find ("index.html") == map.end()
            && LFOLensBinaryData::index_html != nullptr
            && LFOLensBinaryData::index_htmlSize > 0)
        {
            std::vector<std::byte> bytes (static_cast<size_t> (LFOLensBinaryData::index_htmlSize));
            std::memcpy (bytes.data(),
                         LFOLensBinaryData::index_html,
                         static_cast<size_t> (LFOLensBinaryData::index_htmlSize));
            map.emplace ("index.html", EmbeddedAsset { std::move (bytes), "text/html" });
        }

        return map;
    }();

    return cache;
}

/** Serves embedded offline BinaryData assets through JUCE 8 WebBrowserComponent's ResourceProvider. */
std::optional<juce::WebBrowserComponent::Resource> LFOLensAudioProcessorEditor::getResource (
    const juce::String& url) const
{
    const auto& assetCache = getSharedWebAssets();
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
