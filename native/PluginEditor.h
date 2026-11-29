#pragma once

#include "PluginProcessor.h"
#include <juce_gui_extra/juce_gui_extra.h>
#include <cstddef>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

class LFOLensAudioProcessorEditor final : public juce::AudioProcessorEditor
{
public:
    explicit LFOLensAudioProcessorEditor (LFOLensAudioProcessor& processorRef);
    ~LFOLensAudioProcessorEditor() override = default;

    void paint (juce::Graphics& g) override;
    void resized() override;

private:
    struct EmbeddedAsset
    {
        std::vector<std::byte> bytes;
        juce::String mimeType;
    };

    static std::unordered_map<std::string, EmbeddedAsset> loadEmbeddedWebAssets();
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url) const;
    static juce::String getMimeTypeForExtension (const juce::String& extension);
    static juce::WebBrowserComponent::Options createWebViewOptions (LFOLensAudioProcessorEditor& editor);

    LFOLensAudioProcessor& audioProcessor;
    std::unordered_map<std::string, EmbeddedAsset> assetCache;
    juce::WebBrowserComponent webView;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LFOLensAudioProcessorEditor)
};
