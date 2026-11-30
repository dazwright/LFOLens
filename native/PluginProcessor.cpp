#include "PluginProcessor.h"
#include "PluginEditor.h"
#include <algorithm>
#include <cmath>

LFOLensAudioProcessor::LFOLensAudioProcessor()
    : AudioProcessor (BusesProperties()
                          .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
      apvts (*this, nullptr, "LFOLensState", createParameterLayout())
{
    juce::addDefaultFormatsToManager (formatManager);
    loadCachedPluginList();
}

LFOLensAudioProcessor::~LFOLensAudioProcessor()
{
    unloadHostedPlugin();
}

juce::AudioProcessorValueTreeState::ParameterLayout LFOLensAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "wetDry", 1 },
        "Wet / Dry",
        juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
        1.0f));

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "modDepth", 1 },
        "Mod Depth",
        juce::NormalisableRange<float> (0.0f, 2.0f, 0.01f),
        1.0f));

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "outputGain", 1 },
        "Output",
        juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
        0.78f));

    return { params.begin(), params.end() };
}

bool LFOLensAudioProcessor::isSelfPlugin (const juce::PluginDescription& desc)
{
    if (desc.name.equalsIgnoreCase ("LFO Lens")
        && (desc.manufacturerName.equalsIgnoreCase ("Daz Corp")
            || desc.manufacturerName.equalsIgnoreCase ("LFO Lens Audio")))
        return true;

    if (desc.fileOrIdentifier.containsIgnoreCase ("LFO Lens.component")
        || desc.fileOrIdentifier.containsIgnoreCase ("LFO Lens.vst3"))
        return true;

    return false;
}

juce::File LFOLensAudioProcessor::getPluginCacheFile()
{
    auto appData = juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory);
#if JUCE_MAC
    appData = appData.getChildFile ("Application Support");
#endif
    auto dir = appData.getChildFile ("Daz Corp").getChildFile ("LFO Lens");
    dir.createDirectory();
    return dir.getChildFile ("KnownPlugins.xml");
}

juce::File LFOLensAudioProcessor::getDeadMansPedalFile()
{
    return getPluginCacheFile().getSiblingFile ("ScanCrashGuard.txt");
}

void LFOLensAudioProcessor::removeSelfFromKnownPlugins()
{
    const auto types = knownPlugins.getTypes();
    for (const auto& desc : types)
    {
        if (isSelfPlugin (desc))
            knownPlugins.removeType (desc);
    }
}

void LFOLensAudioProcessor::loadCachedPluginList()
{
    const auto cacheFile = getPluginCacheFile();
    if (! cacheFile.existsAsFile())
        return;

    if (const auto xml = juce::parseXML (cacheFile))
    {
        knownPlugins.recreateFromXml (*xml);
        removeSelfFromKnownPlugins();
    }
}

void LFOLensAudioProcessor::saveCachedPluginList()
{
    removeSelfFromKnownPlugins();
    const auto cacheFile = getPluginCacheFile();
    if (const auto xml = knownPlugins.createXml())
        xml->writeTo (cacheFile);
}

bool LFOLensAudioProcessor::loadHostedPlugin (const juce::String& identifier, juce::String& errorOut)
{
    juce::PluginDescription targetDesc;
    bool found = false;

    for (const auto& desc : knownPlugins.getTypes())
    {
        if (desc.createIdentifierString() == identifier)
        {
            targetDesc = desc;
            found = true;
            break;
        }
    }

    if (! found)
    {
        errorOut = "Selected plugin was not found in the scanned plugin list.";
        return false;
    }

    if (isSelfPlugin (targetDesc))
    {
        errorOut = "Cannot host LFO Lens recursively inside itself.";
        return false;
    }

    const double sr = currentSampleRate > 0.0 ? currentSampleRate : 44100.0;
    const int bs = currentBlockSize > 0 ? currentBlockSize : 512;

    auto instance = formatManager.createPluginInstance (targetDesc, sr, bs, errorOut);
    if (instance == nullptr)
    {
        if (errorOut.isEmpty())
            errorOut = "Unable to instantiate " + targetDesc.name + ".";
        return false;
    }

    instance->enableAllBuses();
    instance->setPlayConfigDetails (getTotalNumInputChannels(), getTotalNumOutputChannels(), sr, bs);
    instance->prepareToPlay (sr, bs);

    {
        const juce::ScopedLock lock (hostedPluginLock);
        hostedPlugin = std::move (instance);
        hostedPluginDesc = targetDesc;
        hostedPluginBypassed.store (false, std::memory_order_relaxed);
    }

    return true;
}

void LFOLensAudioProcessor::unloadHostedPlugin()
{
    std::unique_ptr<juce::AudioPluginInstance> oldPlugin;
    {
        const juce::ScopedLock lock (hostedPluginLock);
        oldPlugin = std::move (hostedPlugin);
        hostedPluginDesc = {};
    }
    if (oldPlugin != nullptr)
        oldPlugin->releaseResources();
}

void LFOLensAudioProcessor::setHostedPluginBypass (bool bypassed) noexcept
{
    hostedPluginBypassed.store (bypassed, std::memory_order_relaxed);
}

juce::String LFOLensAudioProcessor::setHostedParameterValue (int paramIndex, float norm01)
{
    const juce::ScopedLock lock (hostedPluginLock);
    if (hostedPlugin == nullptr)
        return {};

    const auto& params = hostedPlugin->getParameters();
    if (paramIndex < 0 || paramIndex >= params.size())
        return {};

    if (auto* param = params[paramIndex])
    {
        const float clamped = juce::jlimit (0.0f, 1.0f, norm01);
        param->setValueNotifyingHost (clamped);
        return param->getCurrentValueAsText();
    }

    return {};
}

juce::var LFOLensAudioProcessor::serializeKnownPlugins() const
{
    juce::Array<juce::var> list;
    const auto types = knownPlugins.getTypes();

    for (const auto& desc : types)
    {
        if (isSelfPlugin (desc))
            continue;

        auto* obj = new juce::DynamicObject();
        obj->setProperty ("id", desc.createIdentifierString());
        obj->setProperty ("name", desc.name);
        obj->setProperty ("manufacturer", desc.manufacturerName.isNotEmpty() ? desc.manufacturerName : "Unknown");
        obj->setProperty ("format", desc.pluginFormatName == "AudioUnit" ? "AU" : desc.pluginFormatName);
        obj->setProperty ("category", desc.isInstrument ? "instrument" : "effect");
        obj->setProperty ("isInstrument", desc.isInstrument);
        obj->setProperty ("pluginCategory", desc.category);
        obj->setProperty ("version", desc.version);
        list.add (juce::var (obj));
    }

    return juce::var (list);
}

juce::var LFOLensAudioProcessor::serializeActiveHostedPlugin() const
{
    const juce::ScopedLock lock (hostedPluginLock);
    if (hostedPlugin == nullptr)
        return {};

    auto* root = new juce::DynamicObject();
    const auto pluginId = hostedPluginDesc.createIdentifierString();

    root->setProperty ("id", pluginId);
    root->setProperty ("name", hostedPluginDesc.name);
    root->setProperty ("manufacturer",
                       hostedPluginDesc.manufacturerName.isNotEmpty()
                           ? hostedPluginDesc.manufacturerName
                           : "Unknown");
    root->setProperty ("format",
                       hostedPluginDesc.pluginFormatName == "AudioUnit"
                           ? "AU"
                           : hostedPluginDesc.pluginFormatName);
    root->setProperty ("category", hostedPluginDesc.isInstrument ? "instrument" : "effect");
    root->setProperty ("bypassed", hostedPluginBypassed.load (std::memory_order_relaxed));
    root->setProperty ("hasEditor", hostedPlugin->hasEditor());

    juce::Array<juce::var> paramList;
    const auto& params = hostedPlugin->getParameters();
    constexpr int maxExposedParams = 64;

    for (int i = 0; i < params.size() && paramList.size() < maxExposedParams; ++i)
    {
        auto* p = params[i];
        if (p == nullptr || ! p->isAutomatable())
            continue;

        auto* pObj = new juce::DynamicObject();
        pObj->setProperty ("index", i);
        pObj->setProperty ("id", "hosted." + juce::String (i));
        pObj->setProperty ("name", p->getName (48));
        pObj->setProperty ("label", p->getLabel());
        pObj->setProperty ("value", static_cast<double> (p->getValue()));
        pObj->setProperty ("defaultValue", static_cast<double> (p->getDefaultValue()));
        pObj->setProperty ("text", p->getCurrentValueAsText());
        paramList.add (juce::var (pObj));
    }

    root->setProperty ("params", juce::var (paramList));
    return juce::var (root);
}

void LFOLensAudioProcessor::setDspConfig (bool filterOn,
                                          int filterModeIdx,
                                          bool gateOn,
                                          bool panOn,
                                          float wetDry,
                                          float outGain) noexcept
{
    filterEnabled.store (filterOn, std::memory_order_relaxed);
    filterMode.store (juce::jlimit (0, 2, filterModeIdx), std::memory_order_relaxed);
    gateEnabled.store (gateOn, std::memory_order_relaxed);
    panEnabled.store (panOn, std::memory_order_relaxed);
    wetDryMix.store (juce::jlimit (0.0f, 1.0f, wetDry), std::memory_order_relaxed);
    outputGain.store (juce::jlimit (0.0f, 1.0f, outGain), std::memory_order_relaxed);
}

void LFOLensAudioProcessor::setModulatedInternalParams (float nextFilterCutoffNorm,
                                                        float nextFilterResoNorm,
                                                        float nextFilterDriveNorm,
                                                        float nextGateDepthNorm,
                                                        float nextGateFloorNorm,
                                                        float nextPanPosNorm,
                                                        float nextPanWidthNorm) noexcept
{
    filterCutoffNorm.store (juce::jlimit (0.0f, 1.0f, nextFilterCutoffNorm), std::memory_order_relaxed);
    filterResoNorm.store (juce::jlimit (0.0f, 1.0f, nextFilterResoNorm), std::memory_order_relaxed);
    filterDriveNorm.store (juce::jlimit (0.0f, 1.0f, nextFilterDriveNorm), std::memory_order_relaxed);
    gateDepthNorm.store (juce::jlimit (0.0f, 1.0f, nextGateDepthNorm), std::memory_order_relaxed);
    gateFloorNorm.store (juce::jlimit (0.0f, 1.0f, nextGateFloorNorm), std::memory_order_relaxed);
    panPosNorm.store (juce::jlimit (0.0f, 1.0f, nextPanPosNorm), std::memory_order_relaxed);
    panWidthNorm.store (juce::jlimit (0.0f, 1.0f, nextPanWidthNorm), std::memory_order_relaxed);
}

const juce::String LFOLensAudioProcessor::getName() const
{
    return JucePlugin_Name;
}

bool LFOLensAudioProcessor::acceptsMidi() const
{
    return true;
}

bool LFOLensAudioProcessor::producesMidi() const
{
    return true;
}

bool LFOLensAudioProcessor::isMidiEffect() const
{
    return false;
}

double LFOLensAudioProcessor::getTailLengthSeconds() const
{
    return 0.0;
}

int LFOLensAudioProcessor::getNumPrograms()
{
    return 1;
}

int LFOLensAudioProcessor::getCurrentProgram()
{
    return 0;
}

void LFOLensAudioProcessor::setCurrentProgram (int index)
{
    juce::ignoreUnused (index);
}

const juce::String LFOLensAudioProcessor::getProgramName (int index)
{
    juce::ignoreUnused (index);
    return {};
}

void LFOLensAudioProcessor::changeProgramName (int index, const juce::String& newName)
{
    juce::ignoreUnused (index, newName);
}

void LFOLensAudioProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    currentSampleRate = sampleRate > 0.0 ? sampleRate : 44100.0;
    currentBlockSize = samplesPerBlock > 0 ? samplesPerBlock : 512;

    const int numOut = std::max (2, getTotalNumOutputChannels());
    dryBuffer.setSize (numOut, currentBlockSize, false, true, true);

    juce::dsp::ProcessSpec spec;
    spec.sampleRate = currentSampleRate;
    spec.maximumBlockSize = static_cast<juce::uint32> (currentBlockSize);
    spec.numChannels = static_cast<juce::uint32> (numOut);
    svfFilter.prepare (spec);
    svfFilter.reset();

    smoothedGain = outputGain.load (std::memory_order_relaxed);

    const juce::ScopedLock lock (hostedPluginLock);
    if (hostedPlugin != nullptr)
    {
        hostedPlugin->setPlayConfigDetails (getTotalNumInputChannels(),
                                            getTotalNumOutputChannels(),
                                            currentSampleRate,
                                            currentBlockSize);
        hostedPlugin->prepareToPlay (currentSampleRate, currentBlockSize);
    }
}

void LFOLensAudioProcessor::releaseResources()
{
    const juce::ScopedLock lock (hostedPluginLock);
    if (hostedPlugin != nullptr)
        hostedPlugin->releaseResources();
}

bool LFOLensAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto mainOut = layouts.getMainOutputChannelSet();
    if (mainOut != juce::AudioChannelSet::mono() && mainOut != juce::AudioChannelSet::stereo())
        return false;

    if (mainOut != layouts.getMainInputChannelSet())
        return false;

    return true;
}

void LFOLensAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer,
                                          juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    if (auto* playHead = getPlayHead())
    {
        if (const auto pos = playHead->getPosition())
        {
            if (const auto bpmOpt = pos->getBpm())
            {
                if (*bpmOpt >= 20.0 && *bpmOpt <= 300.0)
                    hostBpm.store (*bpmOpt, std::memory_order_relaxed);
            }
        }
    }

    const int totalNumInputChannels = getTotalNumInputChannels();
    const int totalNumOutputChannels = getTotalNumOutputChannels();
    const int numSamples = buffer.getNumSamples();

    for (int ch = totalNumInputChannels; ch < totalNumOutputChannels; ++ch)
        buffer.clear (ch, 0, numSamples);

    if (numSamples <= 0)
        return;

    // Keep dry copy for wet/dry blend (no allocation if buffer fits prepared block size)
    const int copyChannels = std::min (buffer.getNumChannels(), dryBuffer.getNumChannels());
    const int copySamples = std::min (numSamples, dryBuffer.getNumSamples());
    for (int ch = 0; ch < copyChannels; ++ch)
        dryBuffer.copyFrom (ch, 0, buffer, ch, 0, copySamples);

    // 1. Run real hosted AU / VST3 plugin if loaded & active (non-blocking try-lock)
    {
        const juce::ScopedTryLock tryLock (hostedPluginLock);
        if (tryLock.isLocked() && hostedPlugin != nullptr
            && ! hostedPluginBypassed.load (std::memory_order_relaxed))
        {
            hostedPlugin->processBlock (buffer, midiMessages);
        }
    }

    // 2. Internal LFO Lens Filter (State-Variable TPT + soft saturation drive)
    if (filterEnabled.load (std::memory_order_relaxed))
    {
        const int mode = filterMode.load (std::memory_order_relaxed);
        svfFilter.setType (mode == 1
                               ? juce::dsp::StateVariableTPTFilterType::bandpass
                               : (mode == 2 ? juce::dsp::StateVariableTPTFilterType::highpass
                                            : juce::dsp::StateVariableTPTFilterType::lowpass));

        const float cutNorm = filterCutoffNorm.load (std::memory_order_relaxed);
        const float hz = 75.0f * std::pow (12000.0f / 75.0f, cutNorm);
        const float maxSafeHz = static_cast<float> (currentSampleRate * 0.45);
        svfFilter.setCutoffFrequency (juce::jlimit (25.0f, maxSafeHz, hz));

        const float reso = 0.707f + filterResoNorm.load (std::memory_order_relaxed) * 7.5f;
        svfFilter.setResonance (reso);

        const float drive = 1.0f + filterDriveNorm.load (std::memory_order_relaxed) * 4.5f;
        const int numCh = buffer.getNumChannels();
        for (int ch = 0; ch < numCh; ++ch)
        {
            auto* data = buffer.getWritePointer (ch);
            for (int i = 0; i < numSamples; ++i)
            {
                const float driven = drive > 1.02f ? std::tanh (data[i] * drive) / std::tanh (drive) : data[i];
                data[i] = svfFilter.processSample (ch, driven);
            }
        }
    }

    // 3. Internal LFO Lens Gate
    if (gateEnabled.load (std::memory_order_relaxed))
    {
        const float depth = gateDepthNorm.load (std::memory_order_relaxed);
        const float floorVal = gateFloorNorm.load (std::memory_order_relaxed);
        const float gateGain = floorVal + (1.0f - floorVal) * depth;
        buffer.applyGain (gateGain);
    }

    // 4. Internal LFO Lens Stereo Pan
    if (panEnabled.load (std::memory_order_relaxed) && buffer.getNumChannels() >= 2)
    {
        const float pan = (panPosNorm.load (std::memory_order_relaxed) * 2.0f - 1.0f)
                          * panWidthNorm.load (std::memory_order_relaxed);
        const float angle = (juce::jlimit (-1.0f, 1.0f, pan) + 1.0f) * 0.25f * juce::MathConstants<float>::pi;
        const float gainL = std::cos (angle) * 1.41421356f;
        const float gainR = std::sin (angle) * 1.41421356f;
        buffer.applyGain (0, 0, numSamples, gainL);
        buffer.applyGain (1, 0, numSamples, gainR);
    }

    // 5. Global Wet / Dry blend
    const float wet = wetDryMix.load (std::memory_order_relaxed);
    if (wet < 0.999f)
    {
        const float dry = 1.0f - wet;
        for (int ch = 0; ch < copyChannels; ++ch)
        {
            auto* wetPtr = buffer.getWritePointer (ch);
            const auto* dryPtr = dryBuffer.getReadPointer (ch);
            for (int i = 0; i < copySamples; ++i)
                wetPtr[i] = dryPtr[i] * dry + wetPtr[i] * wet;
        }
    }

    // 6. Smoothed Output Gain
    const float targetGain = outputGain.load (std::memory_order_relaxed);
    if (std::abs (targetGain - smoothedGain) > 1.0e-5f)
    {
        buffer.applyGainRamp (0, numSamples, smoothedGain, targetGain);
        smoothedGain = targetGain;
    }
    else if (std::abs (targetGain - 1.0f) > 1.0e-5f)
    {
        buffer.applyGain (targetGain);
    }

    // 7. Live Stereo VU Metering
    const float rmsL = buffer.getNumChannels() > 0 ? buffer.getRMSLevel (0, 0, numSamples) : 0.0f;
    const float rmsR = buffer.getNumChannels() > 1 ? buffer.getRMSLevel (1, 0, numSamples) : rmsL;
    const float pkL = buffer.getNumChannels() > 0 ? buffer.getMagnitude (0, 0, numSamples) : 0.0f;
    const float pkR = buffer.getNumChannels() > 1 ? buffer.getMagnitude (1, 0, numSamples) : pkL;

    vuLeft.store (juce::jlimit (0.0f, 1.0f, std::sqrt (rmsL * 2.2f)), std::memory_order_relaxed);
    vuRight.store (juce::jlimit (0.0f, 1.0f, std::sqrt (rmsR * 2.2f)), std::memory_order_relaxed);
    peakLeft.store (pkL > 0.92f, std::memory_order_relaxed);
    peakRight.store (pkR > 0.92f, std::memory_order_relaxed);
}

bool LFOLensAudioProcessor::hasEditor() const
{
    return true;
}

juce::AudioProcessorEditor* LFOLensAudioProcessor::createEditor()
{
    return new LFOLensAudioProcessorEditor (*this);
}

void LFOLensAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    {
        const juce::ScopedLock lock (hostedPluginLock);
        if (hostedPlugin != nullptr)
        {
            state.setProperty ("hostedPluginId", hostedPluginDesc.createIdentifierString(), nullptr);
            state.setProperty ("hostedPluginBypassed", hostedPluginBypassed.load (std::memory_order_relaxed), nullptr);
            juce::MemoryBlock pluginState;
            hostedPlugin->getStateInformation (pluginState);
            state.setProperty ("hostedPluginStateB64", pluginState.toBase64Encoding(), nullptr);
        }
        else
        {
            state.removeProperty ("hostedPluginId", nullptr);
            state.removeProperty ("hostedPluginStateB64", nullptr);
        }
    }

    if (const auto xml = state.createXml())
        copyXmlToBinary (*xml, destData);
}

void LFOLensAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (const auto xmlState = getXmlFromBinary (data, sizeInBytes))
    {
        if (xmlState->hasTagName (apvts.state.getType()))
        {
            auto tree = juce::ValueTree::fromXml (*xmlState);
            apvts.replaceState (tree);

            const auto hostedId = tree.getProperty ("hostedPluginId").toString();
            if (hostedId.isNotEmpty())
            {
                juce::String err;
                if (loadHostedPlugin (hostedId, err))
                {
                    hostedPluginBypassed.store (static_cast<bool> (tree.getProperty ("hostedPluginBypassed", false)),
                                                std::memory_order_relaxed);
                    const auto b64 = tree.getProperty ("hostedPluginStateB64").toString();
                    if (b64.isNotEmpty())
                    {
                        juce::MemoryBlock pluginState;
                        if (pluginState.fromBase64Encoding (b64))
                        {
                            const juce::ScopedLock lock (hostedPluginLock);
                            if (hostedPlugin != nullptr)
                                hostedPlugin->setStateInformation (pluginState.getData(),
                                                                   static_cast<int> (pluginState.getSize()));
                        }
                    }
                }
            }
        }
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new LFOLensAudioProcessor();
}
